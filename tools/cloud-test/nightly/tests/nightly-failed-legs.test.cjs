"use strict";
// The reviewed failed-legs diagnostic (Dec 25 15:41Z product decision: once the fixes merge, rerun only the legs that failed in the last
// full nightly). Review limits it must keep: prior cleanup admission with no bypass; coaching legs stay refused by every other
// path; exact run/leg/row proof, quota/caps, cleanup and shared-account prerequisites; never 23/23; J3.a's Claude cap unchanged.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { selectionRecord, planRuns } = require('../nightly-plan.cjs');
const selector = require('../test-selection.cjs');
const { DISPATCHES } = require('../regression-sequence.cjs');
const { selectionCatalog, hasEvaluatedRowAdapter } = require('../receipt-subtests.cjs');
const { provenRows } = require('./planned-rows-fixture.cjs');
const { buildHostedNightlyReport, renderHostedNightlySummary } = require('../hosted-nightly-report.cjs');
const { priorCleanupAdmission } = require('../prior-cleanup-gate.cjs');
const { buildCleanupRecord } = require('../nightly-cleanup-record.cjs');
const { REQUIRED } = require('../schedule-node-contract.cjs');
const { FILES, buildNightlyAuthorityFiles, failedLegsSelection } = require('../make-nightly-authority-files.cjs');
const { verifyManualOccurrence } = require('../manual-occurrence.cjs');
const { nightlyPlan } = require('../prepare-hosted-browser-admission.cjs');
const diag = require('../failed-legs-diagnostic.cjs');

const ref = require('../failed-legs-reference.cjs');
const { rerunBindingRefusal } = require('../prepare-hosted-browser-admission.cjs');

const sha = (c) => c.repeat(40);
const SOURCE = sha('c'), SERVED = sha('b');
const RERUN_OF = '51804393186';
// The failed and held legs of full run 51804393186 (J1.a, J1.b, J1.d, J3.a, J3.b FAIL; J4.a, J5.c, J6 HOLD): their union,
// which is NOT a reviewed selection. Only the two reviewed selections below are accepted, each exactly.
const FAILED = ['J1.a', 'J1.b', 'J1.d', 'J3.a', 'J3.b', 'J4.a', 'J5.c', 'J6'];
const COACHING_4 = ['J1.a', 'J1.b', 'J1.d', 'J4.a', 'J5.c', 'J6'];
const COACHING_11 = ['J3.a', 'J3.b'];
const HEAD_21EE = '21ee29d367cdcf2afce61e55fd73b4e5fd14e13c';
// The prior report's identity, as read from the Actions API (GET actions/runs/51804393186 and its artifacts) and the
// state claim on Dec 25, 16:4xZ. The committed copy must give exactly this.
const REPORT = Object.freeze({ referenceSha256: '0dac54c07fa56b0cfd326668e2fab11bc09199254e6145a6c968be02ff591440',
    workflow: '.github/workflows/nightly-node.yml', event: 'workflow_dispatch', headBranch: 'main', headSha: HEAD_21EE, servedSha: HEAD_21EE,
    attempt: 1, conclusion: 'failure', claim: 'occurrence/2026-12-25-run-51804393186.json', artifactName: 'nightly-journey-report-51804393186-1',
    artifactId: 17858102199, artifactDigest: 'sha256:88b6b1f450cf6a6d451bffc391e5451da5b30dd9431888af5498128aaffe1f01', artifactSize: 6325 });
// Full run 52797861259 (Dec 30): J3.a and J3.b FAIL; J1.f and J7.d NOT RUN, because their stack never started. Its report identity,
// as read from the Actions API, and the state claim.
const DEC30_RUN = '52797861259', DEC30_LEGS = ['J1.f', 'J3.a', 'J3.b', 'J7.d'], HEAD_001C = '001c6f3c786733af3be5315a3ac43a065f0cf8ac';
const DEC30_REPORT = Object.freeze({ referenceSha256: '0cde7cfff79b3fff98bcc35edb739666a4079d63678a5089a94699bbe065bfc4',
    workflow: '.github/workflows/nightly-node.yml', event: 'workflow_dispatch', headBranch: 'main', headSha: HEAD_001C, servedSha: HEAD_001C,
    attempt: 1, conclusion: 'failure', claim: 'occurrence/2026-12-30-run-52797861259.json', artifactName: 'nightly-journey-report-52797861259-1',
    artifactId: 18264276335, artifactDigest: 'sha256:ab9ca0b0cd1cf93eb4cc0b5aad462535805af7d6a093b081de41cc453a2f1e7f', artifactSize: 6771 });
const dec30 = (legs = DEC30_LEGS, extra = {}) => record({ mode: 'failed-legs', legs, rerunOf: DEC30_RUN, report: { ...DEC30_REPORT }, ...extra }, legs);
const record = (request, authorized, runId = '901') => selectionRecord({ binding: { state: 'MATCH', servedSha: SERVED }, checkoutSha: SOURCE,
    input: { runId, attempt: 1, ...(request ? { request, authorized } : {}) } });
const failedLegs = (legs, extra = {}) => record({ mode: 'failed-legs', legs, rerunOf: RERUN_OF, report: { ...REPORT }, ...extra }, legs);
const resolve = (legs, extra = {}) => selector.resolveSelection(selectionCatalog().catalog,
    { mode: 'failed-legs', legs, rerunOf: RERUN_OF, report: { ...REPORT }, ...extra });
const planned = (r) => { assert.equal(r.state, 'PLANNED', `${r.reason} ${JSON.stringify(r.legs ?? r.detail ?? '')}`); return r.plan; };
const reDigest = (plan) => { const { digest, ...body } = plan; return { ...body, digest: createHash('sha256').update(selector.canonical(body)).digest('hex') }; };

test('the two reviewed selections plan exactly their legs, each with its full-run subtests, reviewed coaching and prior report', () => {
    const full = planned(record(null));
    const of = (p, leg) => p.tests.filter(t => t.split('::')[0] === leg);
    for (const [legs, count, jobs, coaching, id] of [
        [COACHING_4, 103, ['coaching-j1', 'ordinary-j1-d', 'ordinary-j4-a', 'ordinary-j5-c', 'ordinary-j6'], { 'coaching-j1': 4 }, 'coaching-4'],
        [COACHING_11, 69, ['coaching-j3-a', 'coaching-j3-b'], { 'coaching-j3-a': 7, 'coaching-j3-b': 4 }, 'coaching-11']]) {
        const plan = planned(failedLegs(legs));
        assert.equal(plan.scope, 'subset');
        assert.equal(plan.mode, 'failed-legs');
        assert.equal(plan.diagnostic, 'failed-legs');
        assert.equal(plan.rerunOf, RERUN_OF);
        assert.deepEqual(plan.rerunReport, REPORT, 'the plan digest binds the prior report identity');
        assert.deepEqual(plan.reviewedSelection, { id, coachingRequests: Object.values(coaching).reduce((a, b) => a + b, 0) });
        assert.deepEqual(plan.legs, [...legs].sort());
        assert.deepEqual(plan.requestedLegs, [...legs].sort());
        assert.deepEqual([plan.prerequisites, plan.reportFilters, plan.incidental], [[], [], []]);
        // Every selected leg's planned subtests are exactly the subtests the full nightly plans for it.
        for (const leg of legs) { assert.deepEqual(of(plan, leg), of(full, leg), leg); assert.ok(of(plan, leg).length > 0, leg); }
        assert.equal(plan.tests.length, count);
        const runs = Object.fromEntries(plan.runs.map(r => [r.job, r]));
        assert.deepEqual(Object.keys(runs).sort(), jobs);
        for (const job of jobs) assert.equal(runs[job].coaching, coaching[job], job);
        assert.ok(selector.verifyPlan(plan) && selector.isFailedLegsPlan(plan));
        // A reordered request is the same set: the same plan.
        assert.equal(planned(failedLegs([...legs].reverse())).digest, plan.digest);
    }
    // Together they are the 171 subtests the full nightly plans for the eight failed and held legs.
    assert.equal(103 + 69, FAILED.reduce((n, leg) => n + of(full, leg).length, 0));
    assert.deepEqual(planned(failedLegs(COACHING_4)).runs.find(r => r.job === 'coaching-j1').legs, ['J1.a', 'J1.b']);
    assert.equal(DISPATCHES.find(d => d.id === 'J1.d').coaching, 0);
    assert.equal(DISPATCHES.find(d => d.id === 'J1.d').consent, 'save_on');
});

test('only the reviewed selections: any other subset, a superset and the 8-leg union are refused', () => {
    for (const legs of [FAILED, ['J1.a', 'J1.b'], ['J1.a', 'J1.b', 'J1.d'], ['J1.d'], ['J3.a'], ['J3.b'], ['J4.a', 'J5.c', 'J6'],
        COACHING_4.filter(l => l !== 'J6'), [...COACHING_4, 'J1.c'], [...COACHING_11, 'J4.a'], [...COACHING_11, 'J1.a', 'J1.b'], ['J4.a'], ['J6']]) {
        const s = resolve(legs);
        assert.deepEqual([s.ok, s.reason], [false, 'selection-failed-legs-not-reviewed'], legs.join(','));
        const r = failedLegs(legs);
        assert.deepEqual([r.state, r.reason, r.plan], ['REFUSED', 'selection-failed-legs-not-reviewed', null], legs.join(','));
    }
    // The reviewed table is exactly these sets, each for its own prior run only, and each set holds its own prerequisites.
    assert.deepEqual(ref.REVIEWED_SELECTIONS.map(x => [x.id, x.rerunOf, [...x.legs].sort(), x.coachingRequests]),
        [['coaching-4', RERUN_OF, [...COACHING_4].sort(), 4], ['coaching-11', RERUN_OF, [...COACHING_11].sort(), 11],
            ['deletion-coaching-11', DEC30_RUN, [...DEC30_LEGS].sort(), 11]]);
    assert.deepEqual(Object.keys(ref.REVIEWED_RERUNS).sort(), [RERUN_OF, DEC30_RUN].sort());
    for (const x of ref.REVIEWED_SELECTIONS) for (const leg of x.legs) assert.ok(diag.allowedInFailedLegs(leg), leg);
});

test('shared-account prerequisites: J1.b without J1.a (or J1.a without J1.b) is refused, never silently completed', () => {
    for (const [legs, leg, prerequisite] of [[COACHING_4.filter(l => l !== 'J1.a'), 'J1.b', 'J1.a'], [['J1.b'], 'J1.b', 'J1.a'],
        [['J1.b', 'J3.a', 'J3.b'], 'J1.b', 'J1.a'], [COACHING_4.filter(l => l !== 'J1.b'), 'J1.a', 'J1.b']]) {
        const r = failedLegs(legs);
        assert.equal(r.state, 'REFUSED');
        assert.equal(r.reason, 'selection-failed-legs-prerequisite-missing', legs.join(','));
        assert.equal(r.plan, null);
        const s = resolve(legs);
        assert.deepEqual([s.ok, s.leg, s.prerequisite], [false, leg, prerequisite]);
    }
});

test('the request is whole legs, one prior run and its report identity, nothing else; authority must cover every leg', () => {
    const req = (o) => ({ mode: 'failed-legs', legs: COACHING_11, rerunOf: RERUN_OF, report: { ...REPORT }, ...o });
    const bad = [
        req({ legs: ['J3.a::x', 'J3.b'] }), req({ legs: ['J3.a', 'J3.a'] }), req({ legs: [] }), req({ rerunOf: 'run-1' }),
        req({ tags: ['x'] }), req({ legs: ['J9.b'] }), { mode: 'failed-legs', legs: COACHING_11, rerunOf: RERUN_OF },
        { mode: 'failed-legs', legs: COACHING_11, report: { ...REPORT } },
    ];
    for (const request of bad) assert.equal(record(request, ['J3.a', 'J3.b', 'J9.b']).state, 'REFUSED', JSON.stringify(request));
    // Authority narrower than the legs: refused before any reservation.
    assert.equal(record(req({}), ['J3.a']).reason, 'plan-scope-not-authorized');
    // A plan without the bound identity is never built.
    const sel = resolve(COACHING_11);
    for (const broken of [{ ...sel, rerunReport: null }, { ...sel, reviewedSelection: undefined }, { ...sel, rerunOf: '901' }])
        assert.equal(selector.buildPlan({ catalog: selectionCatalog().catalog, selection: broken, authorized: COACHING_11, runs: planRuns(COACHING_11, { withCoaching: true }),
            run: { runId: '901', attempt: 1, sourceSha: SOURCE, servedSha: SERVED } }).reason, 'plan-failed-legs-rerun-invalid');
});

test('binding: a wrong rerunOf is refused; the prior run can never be this run', () => {
    for (const rerunOf of ['51690450753', '51804393187', '1']) {
        assert.equal(resolve(COACHING_4, { rerunOf }).reason, 'selection-failed-legs-rerun-not-reviewed', rerunOf);
        assert.equal(failedLegs(COACHING_4, { rerunOf }).reason, 'selection-failed-legs-rerun-not-reviewed', rerunOf);
    }
    assert.equal(record({ mode: 'failed-legs', legs: COACHING_11, rerunOf: RERUN_OF, report: { ...REPORT } }, COACHING_11, RERUN_OF).reason,
        'plan-failed-legs-rerun-invalid');
    assert.throws(() => failedLegsSelection({ legs: COACHING_4, rerunOf: '51690450753' }), /failed-legs-selection-failed-legs-rerun-not-reviewed/);
});

test('binding: the approval\'s report identity must equal the committed copy exactly (digest, head SHA, attempt, workflow, ...)', () => {
    const changes = { referenceSha256: 'e'.repeat(64), artifactDigest: `sha256:${'e'.repeat(64)}`, artifactId: 17858102198, artifactSize: 6324,
        artifactName: 'nightly-journey-report-51804393186-2', headSha: sha('d'), servedSha: sha('d'), attempt: 2,
        workflow: '.github/workflows/nightly.yml', event: 'schedule', headBranch: 'dev', conclusion: 'success', claim: 'occurrence/2026-12-25.json' };
    assert.deepEqual(Object.keys(changes).sort(), Object.keys(REPORT).sort(), 'every identity field is tried');
    for (const [k, v] of Object.entries(changes)) for (const legs of [COACHING_4, COACHING_11]) {
        assert.equal(resolve(legs, { report: { ...REPORT, [k]: v } }).reason, 'selection-failed-legs-report-identity-mismatch', k);
        assert.equal(failedLegs(legs, { report: { ...REPORT, [k]: v } }).reason, 'selection-failed-legs-report-identity-mismatch', k);
    }
    const { artifactDigest: _a, ...missing } = REPORT;
    for (const report of [missing, { ...REPORT, extra: 1 }, null, 'sha256:88b6', [REPORT]])
        assert.equal(resolve(COACHING_4, { report }).reason, 'selection-failed-legs-report-identity-mismatch', JSON.stringify(report));
});

test('the committed report copy: pinned by digest, the official verdicts, and a listed leg that PASSed there is refused', () => {
    const file = path.join(__dirname, '..', 'failed-legs-reference', 'run-51804393186.json');
    const bytes = fs.readFileSync(file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.REVIEWED_RERUNS[RERUN_OF].sha256);
    assert.equal(ref.REVIEWED_RERUNS[RERUN_OF].sha256, REPORT.referenceSha256);
    const loaded = ref.loadReference(RERUN_OF);
    assert.equal(loaded.ok, true);
    assert.deepEqual(ref.referenceIdentity(loaded), REPORT);
    assert.deepEqual(loaded.reference.legVerdicts, { 'J1.a': 'FAIL', 'J1.b': 'FAIL', 'J1.d': 'FAIL', 'J3.a': 'FAIL', 'J3.b': 'FAIL',
        'J4.a': 'HOLD', 'J5.c': 'HOLD', 'J6': 'HOLD' });
    // One changed byte in the copy: refused, whatever it says.
    const flipped = Buffer.from(bytes.toString('utf8').replace('"J6": "HOLD"', '"J6": "PASS"'));
    assert.notDeepEqual(flipped, bytes);
    assert.equal(ref.resolveReviewedRerun({ rerunOf: RERUN_OF, legs: COACHING_4, report: REPORT }, { read: () => flipped }).reason,
        'selection-failed-legs-reference-unverified');
    // Re-pinned to that copy (as a reviewer would have to): a listed leg PASS in the report is refused, and so is one missing.
    const pinned = (b) => ({ read: () => b, pins: { [RERUN_OF]: { file: 'x', sha256: createHash('sha256').update(b).digest('hex') } } });
    const idOf = (b) => ({ ...REPORT, referenceSha256: createHash('sha256').update(b).digest('hex') });
    const passed = ref.resolveReviewedRerun({ rerunOf: RERUN_OF, legs: COACHING_4, report: idOf(flipped) }, pinned(flipped));
    assert.deepEqual([passed.ok, passed.reason, passed.leg, passed.verdict], [false, 'selection-failed-legs-leg-not-failed-in-report', 'J6', 'PASS']);
    const gone = Buffer.from(bytes.toString('utf8').replace(',\n    "J3.a": "FAIL"', ''));
    assert.notDeepEqual(gone, bytes);
    const missing = ref.resolveReviewedRerun({ rerunOf: RERUN_OF, legs: COACHING_11, report: idOf(gone) }, pinned(gone));
    assert.deepEqual([missing.reason, missing.leg, missing.verdict], ['selection-failed-legs-leg-not-failed-in-report', 'J3.a', null]);
    // The other selection is unaffected by a leg it does not list; the unchanged copy re-pinned resolves as the real one.
    assert.equal(ref.resolveReviewedRerun({ rerunOf: RERUN_OF, legs: COACHING_11, report: idOf(flipped) }, pinned(flipped)).ok, true);
    assert.deepEqual(ref.resolveReviewedRerun({ rerunOf: RERUN_OF, legs: COACHING_4, report: REPORT }, pinned(bytes)).selection,
        { id: 'coaching-4', coachingRequests: 4 });
    for (const verdict of ['HOLD', 'INVALID', 'FAIL']) assert.ok(ref.NOT_PASSED.includes(verdict));
    assert.equal(ref.NOT_PASSED.includes('PASS'), false);
});

// Trimmed from the Actions API and the state ref as read on Dec 25 (content-free metadata only).
const API_RUN = Object.freeze({ id: 51804393186, name: 'Nightly J1-J9 Node parent', path: '.github/workflows/nightly-node.yml', event: 'workflow_dispatch',
    head_branch: 'main', head_sha: HEAD_21EE, run_attempt: 1, status: 'completed', conclusion: 'failure',
    repository: { full_name: 'relativityE/speaksharp' }, head_repository: { full_name: 'relativityE/speaksharp' } });
const API_ARTIFACTS = Object.freeze({ total_count: 1, artifacts: [{ id: 17858102199, name: 'nightly-journey-report-51804393186-1', size_in_bytes: 6325,
    expired: false, digest: 'sha256:88b6b1f450cf6a6d451bffc391e5451da5b30dd9431888af5498128aaffe1f01',
    workflow_run: { id: 51804393186, head_branch: 'main', head_sha: HEAD_21EE } }] });
const API_CLAIM = Object.freeze({ schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-25T03:00:00Z', runId: RERUN_OF, attempt: 1,
    sourceSha: HEAD_21EE, servedSha: HEAD_21EE, policyDigest: 'faab848e6ebcc5bd7f06c074b8c214fad24fc8b42b590ac5fa647f780d724e2b' });

test('issuer: before any reservation the prior run, its report artifact and its claim are re-read and must match', async () => {
    const id = (o = {}) => ({ identity: REPORT, rerunOf: RERUN_OF, run: API_RUN, artifacts: API_ARTIFACTS, claim: API_CLAIM, ...o });
    assert.equal(ref.rerunIdentityProblem(id()), null);
    // Expired, the artifact still names the same id, size and digest: still the same report.
    assert.equal(ref.rerunIdentityProblem(id({ artifacts: { artifacts: [{ ...API_ARTIFACTS.artifacts[0], expired: true }] } })), null);
    const a0 = API_ARTIFACTS.artifacts[0];
    const bad = {
        'head sha': { run: { ...API_RUN, head_sha: sha('d') } }, attempt: { run: { ...API_RUN, run_attempt: 2 } },
        workflow: { run: { ...API_RUN, path: '.github/workflows/nightly.yml' } }, event: { run: { ...API_RUN, event: 'schedule' } },
        'run id': { run: { ...API_RUN, id: 51804393187 } }, conclusion: { run: { ...API_RUN, conclusion: 'success' } },
        status: { run: { ...API_RUN, status: 'in_progress' } }, fork: { run: { ...API_RUN, head_repository: { full_name: 'x/speaksharp' } } },
        'artifact digest': { artifacts: { artifacts: [{ ...a0, digest: `sha256:${'e'.repeat(64)}` }] } },
        'artifact id': { artifacts: { artifacts: [{ ...a0, id: 1 }] } }, 'artifact size': { artifacts: { artifacts: [{ ...a0, size_in_bytes: 6326 }] } },
        'artifact run': { artifacts: { artifacts: [{ ...a0, workflow_run: { ...a0.workflow_run, head_sha: sha('d') } }] } },
        'artifact gone': { artifacts: { artifacts: [] } }, 'artifact twice': { artifacts: { artifacts: [a0, a0] } },
        'claim served': { claim: { ...API_CLAIM, servedSha: sha('d') } }, 'claim source': { claim: { ...API_CLAIM, sourceSha: sha('d') } },
        'claim run': { claim: { ...API_CLAIM, runId: '51804393187' } }, 'claim gone': { claim: null },
    };
    for (const [name, o] of Object.entries(bad)) assert.equal(ref.rerunIdentityProblem(id(o)), 'failed-legs-report-identity-mismatch', name);
    // Through the issuer's own step: three read-only GETs inside the repository, in the shapes makeGh allows.
    const plan = planned(failedLegs(COACHING_11));
    const seen = [];
    const fake = (over = {}) => async (p) => {
        seen.push(p);
        if (p.endsWith('/actions/runs/51804393186')) return over.run ?? API_RUN;
        if (p.includes('/artifacts?name=')) return over.artifacts ?? API_ARTIFACTS;
        if (p.includes('/contents/occurrence/')) return { type: 'file', encoding: 'base64', size: 297,
            content: Buffer.from(JSON.stringify(over.claim ?? API_CLAIM)).toString('base64') };
        throw Error(`unexpected ${p}`);
    };
    assert.equal(await rerunBindingRefusal(plan, fake()), null);
    assert.deepEqual(seen, ['/repos/relativityE/speaksharp/actions/runs/51804393186',
        '/repos/relativityE/speaksharp/actions/runs/51804393186/artifacts?name=nightly-journey-report-51804393186-1',
        '/repos/relativityE/speaksharp/contents/occurrence/2026-12-25-run-51804393186.json?ref=nightly-regression-state']);
    for (const p of seen) assert.ok(/^[a-zA-Z0-9._/=?-]+$/.test(p) && !p.includes('..'), p);
    assert.deepEqual(await rerunBindingRefusal(plan, fake({ artifacts: { artifacts: [{ ...a0, digest: `sha256:${'0'.repeat(64)}` }] } })),
        { admitted: false, reason: 'nightly-plan-failed-legs-report-identity-mismatch' });
    assert.deepEqual(await rerunBindingRefusal(plan, fake({ run: { ...API_RUN, head_sha: sha('d') } })),
        { admitted: false, reason: 'nightly-plan-failed-legs-report-identity-mismatch' });
    // Every other plan: no read at all.
    assert.equal(await rerunBindingRefusal(planned(record(null)), async () => { throw Error('read'); }), null);
    assert.equal(await rerunBindingRefusal(planned(record({ mode: 'custom', ids: ['J4.a'] }, ['J4.a'])), async () => { throw Error('read'); }), null);
    // The issuer calls it right after the plan, before reviewed pairs, prior cleanup or any claim.
    const src = fs.readFileSync(path.join(__dirname, '../prepare-hosted-browser-admission.cjs'), 'utf8');
    const at = (x) => { const i = src.indexOf(x); assert.ok(i > 0, x); return i; };
    assert.ok(at('const unbound=await rerunBindingRefusal(plan.plan,readGithub);') < at("readPinnedAuthority(api,env.NIGHTLY_AUTHORITY_COMMIT,'reviewed-browser-standing.json'"));
    assert.ok(at('if(unbound)return unbound;') < at('const prior=await admitAfterPriorCleanup('));
});

test('a custom plan may choose the coaching legs, with their reviewed request counts; the failed-legs mode still allows only its reviewed sets', () => {
    for (const ids of [['J1.a', 'J1.b'], ['J1.b'], ['J3.a'], ['J3.b'], ['J1.a::open-mic-first-session'.split('::')[0]]]) {
        const r = record({ mode: 'custom', ids }, ['J1.a', 'J1.b', 'J3.a', 'J3.b']);
        assert.deepEqual([r.state, r.reason, r.plan.scope, r.plan.mode], ['PLANNED', null, 'subset', 'custom'], ids.join(','));
        for (const run of r.plan.runs) assert.equal(run.coaching, DISPATCHES.find(d => d.id === run.dispatch).coaching, run.dispatch);
    }
    for (const legs of [['J8.a', 'J8.b', 'J8.c'], ['J1.e'], ['J1.e', 'J1.f', 'J7.d'], ['J2'], ['J9.a'], ['J1.a', 'J1.b', 'J8.a', 'J8.b', 'J8.c']]) {
        const r = failedLegs(legs);
        assert.equal(r.state, 'REFUSED', legs.join(','));
        assert.equal(r.reason, 'selection-failed-legs-not-reviewed', legs.join(','));
        // Behind the reviewed sets, trial, billing and J8 legs are not allowed in this mode at all.
        for (const leg of legs.filter(l => !diag.LEG_VERDICT_LEGS.includes(l) && !diag.SANDBOX_DELETION_LEGS.includes(l))) assert.equal(diag.allowedInFailedLegs(leg), false, leg);
    }
    // The allowed set is exactly the legs of the J1, J3.a and J3.b coaching dispatches, none of which has a row adapter.
    const legsOf = (id) => Object.values(DISPATCHES.find(d => d.id === id).suites).flat();
    assert.deepEqual([...diag.LEG_VERDICT_LEGS].sort(), diag.LEG_VERDICT_DISPATCHES.flatMap(legsOf).sort());
    for (const leg of diag.LEG_VERDICT_LEGS) assert.equal(hasEvaluatedRowAdapter(leg), false, leg);
    assert.deepEqual(diag.LEG_VERDICT_DISPATCHES.map(id => DISPATCHES.find(d => d.id === id).coaching > 0), [true, true, true]);
    // No selection is configured by name.
    const { CONFIG } = require('../nightly-selection-config.cjs');
    assert.deepEqual([CONFIG.named, CONFIG.tags], [{}, {}]);
});

test('quota/caps: each plan carries exactly its reviewed total (4 or 11) and must fit one free Gemini day', () => {
    const p4 = planned(failedLegs(COACHING_4)), p11 = planned(failedLegs(COACHING_11));
    assert.deepEqual(diag.failedLegsQuota(p4.runs), { ok: true, coachingRequests: 4, geminiDailyRequests: 20,
        perDispatch: { J1: { requests: 4, claudeFallbackCap: 4 } } });
    assert.deepEqual(diag.failedLegsQuota(p11.runs), { ok: true, coachingRequests: 11, geminiDailyRequests: 20,
        perDispatch: { 'J3.a': { requests: 7, claudeFallbackCap: 7 }, 'J3.b': { requests: 4, claudeFallbackCap: 4 } } });
    assert.deepEqual([diag.failedLegsTermsProblem(p4), diag.failedLegsTermsProblem(p11)], [null, null]);
    // Exceeded: over the day's budget, refused.
    assert.equal(diag.failedLegsTermsProblem(p11, { ceiling: 10 }), 'failed-legs-coaching-over-daily-budget');
    assert.deepEqual(diag.failedLegsQuota(p11.runs, { ceiling: 10 }), { ok: false, reason: 'failed-legs-coaching-over-daily-budget', total: 11, ceiling: 10 });
    // A changed reviewed count (a dispatch's coaching budget edited, the plan built to match it): refused, not the reviewed total.
    const changed = (id, n) => DISPATCHES.map(d => (d.id === id ? { ...d, coaching: n } : d));
    const carry = (plan, job, n) => ({ ...plan, runs: plan.runs.map(r => (r.job === job ? { ...r, coaching: n } : r)) });
    for (const [plan, id, job, n] of [[p4, 'J1', 'coaching-j1', 5], [p4, 'J1', 'coaching-j1', 3], [p11, 'J3.a', 'coaching-j3-a', 8], [p11, 'J3.b', 'coaching-j3-b', 3]]) {
        const dispatches = changed(id, n);
        assert.equal(diag.failedLegsQuota(carry(plan, job, n).runs, { dispatches }).ok, true, 'per-dispatch it is consistent');
        assert.equal(diag.failedLegsTermsProblem(carry(plan, job, n), { dispatches }), 'failed-legs-quota-not-reviewed', `${id} ${n}`);
    }
    // The selection's own reviewed total cannot be edited on a plan either.
    for (const reviewedSelection of [{ id: 'coaching-4', coachingRequests: 5 }, { id: 'coaching-11', coachingRequests: 4 }, { id: 'coaching-4' }])
        assert.equal(diag.failedLegsTermsProblem({ ...p4, reviewedSelection }), 'failed-legs-selection-not-reviewed');
    // A raised, lowered, added or dropped count is not the reviewed one, refused.
    const tamper = (plan, job, fn) => plan.runs.map(r => (r.job === job ? fn({ ...r }) : r));
    for (const runs of [tamper(p11, 'coaching-j3-a', r => ({ ...r, coaching: 8 })), tamper(p11, 'coaching-j3-a', r => ({ ...r, coaching: 6 })),
        tamper(p4, 'ordinary-j1-d', r => ({ ...r, coaching: 1 })), tamper(p4, 'ordinary-j1-d', r => ({ ...r, coaching: 0 })),
        tamper(p4, 'coaching-j1', r => { delete r.coaching; return r; }), tamper(p4, 'coaching-j1', r => ({ ...r, dispatch: 'J9' }))])
        assert.deepEqual(diag.failedLegsQuota(runs), { ok: false, reason: 'failed-legs-quota-unreviewed' });
    // The report refuses a stored plan whose coaching, selection or bound report was changed, even with its digest recomputed.
    const binding = { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
    for (const stored of [reDigest({ ...p11, runs: tamper(p11, 'coaching-j3-a', r => ({ ...r, coaching: 9 })) }),
        reDigest({ ...p11, tests: p11.tests.filter(t => t !== p11.tests.find(x => x.startsWith('J3.a::'))) }),
        reDigest({ ...p4, reviewedSelection: { id: 'coaching-4', coachingRequests: 5 } }),
        reDigest({ ...p4, rerunReport: { ...REPORT, artifactDigest: `sha256:${'0'.repeat(64)}` } }),
        reDigest({ ...p4, rerunReport: { ...REPORT, headSha: sha('d') } }),
        reDigest({ ...p4, rerunOf: '51690450753' })]) {
        assert.ok(selector.verifyPlan(stored));
        assert.deepEqual(buildHostedNightlyReport({ binding, receipts: [], plan: stored }).selection,
            { verdict: 'NOT_SET', reason: 'nightly-plan-diagnostic-unverified' });
    }
});

test("Claude caps: the mirror equals the live guard's constants, 7 for J3.a alone (PO 12-25) and min(4, budget) for the rest", () => {
    const src = fs.readFileSync(path.join(__dirname, '../../../../tests/live/helpers/rwtCoachingCollector.ts'), 'utf8');
    assert.match(src, /export const CLAUDE_FALLBACK_CAP = 4;/);
    assert.equal(diag.CLAUDE_FALLBACK_CAP, 4);
    assert.match(src, /export const J3A_CLAUDE_FALLBACK_CAP = 7;/);
    assert.equal(diag.J3A_CLAUDE_FALLBACK_CAP, 7);
    assert.match(src, /fallbackCap: number = CLAUDE_FALLBACK_CAP\)/);
    assert.match(src, /grant === 'fallback' \? Math\.min\(fallbackCap, maximum\)/);
    // Only the Focus journey's J3.a fixture asks for the larger cap.
    const live = path.join(__dirname, '../../../../tests/live');
    const users = fs.readdirSync(live, { recursive: true }).map(String).filter(f => f.endsWith('.ts')
        && fs.readFileSync(path.join(live, f), 'utf8').includes('claudeFallbackCap: ')).map(f => path.basename(f));
    assert.deepEqual(users, ['rwtFocusPointsJourney.ts']);
    assert.match(fs.readFileSync(path.join(live, 'helpers/rwtFocusPointsJourney.ts'), 'utf8'),
        /fixtureKey === 'focus_points_tts' \? \{ claudeFallbackCap: J3A_CLAUDE_FALLBACK_CAP \} : \{\}/);
    assert.equal(DISPATCHES.find(d => d.id === 'J3.a').coaching, 7);
});

test('the label can never be added to, or dropped from, a plan: verifyPlan refuses both even with a recomputed digest', () => {
    const plan = planned(failedLegs(COACHING_11));
    const { diagnostic: _d, rerunOf: _r, rerunReport: _rr, reviewedSelection: _rs, ...stripped } = plan;
    assert.equal(selector.verifyPlan(reDigest(stripped)), false);
    for (const k of ['diagnostic', 'rerunOf', 'rerunReport', 'reviewedSelection']) {
        const { [k]: _gone, ...less } = plan;
        assert.equal(selector.verifyPlan(reDigest(less)), false, k);
    }
    // Relabelled as a custom subset it is just that plan: its whole legs keep the strict leg verdict, and it still qualifies for nothing more.
    const relabelled = reDigest({ ...stripped, mode: 'custom' });
    const sel = buildHostedNightlyReport({ binding: { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED },
        receipts: receiptsFor(relabelled), plan: relabelled }).selection;
    assert.deepEqual([sel.qualification, sel.parents['J3.a'].status, sel.verdict === 'PASS', sel.fullPass], ['subset-only', 'PASS', true, false]);
    assert.equal(selector.verifyPlan(reDigest({ ...plan, rerunOf: '901' })), false, 'rerunOf of itself');
    assert.equal(selector.verifyPlan(reDigest({ ...plan, scope: 'full' })), false);
    assert.equal(selector.verifyPlan(reDigest({ ...plan, prerequisites: ['J1.a'] })), false);
    const custom = planned(record({ mode: 'custom', ids: ['J4.a'] }, ['J4.a']));
    const fields = { diagnostic: 'failed-legs', rerunOf: RERUN_OF, rerunReport: { ...REPORT }, reviewedSelection: { id: 'coaching-4', coachingRequests: 4 } };
    assert.equal(selector.verifyPlan(reDigest({ ...custom, ...fields })), false);
    const forged = reDigest({ ...custom, mode: 'failed-legs', ...fields });
    assert.equal(selector.verifyPlan(forged), true, 'a well-formed failed-legs shape verifies; the report then checks its reviewed terms');
    assert.deepEqual(buildHostedNightlyReport({ binding: { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED }, receipts: [], plan: forged }).selection,
        { verdict: 'NOT_SET', reason: 'nightly-plan-diagnostic-unverified' }, 'J4.a alone is not a reviewed selection');
});

test('ordinary-only subsets and the full nightly are unchanged: no diagnostic fields, no coaching on runs', () => {
    const KEYS = ['catalogDigest', 'digest', 'incidental', 'legs', 'mode', 'name', 'prerequisites', 'reportFilters', 'requested',
        'requestedLegs', 'run', 'runs', 'schema', 'scope', 'tests'];
    for (const p of [planned(record({ mode: 'custom', ids: ['J4.a'] }, ['J4.a'])), planned(record({ mode: 'custom', ids: ['J4.a', 'J5.c', 'J6'] }, ['J4.a', 'J5.c', 'J6'])),
        planned(record(null))]) {
        assert.deepEqual(Object.keys(p).sort(), KEYS);
        assert.ok(p.runs.every(r => !Object.hasOwn(r, 'coaching')));
        assert.equal(selector.isFailedLegsPlan(p), false);
    }
    assert.ok(planRuns(['J1.a', 'J1.b']).every(r => !Object.hasOwn(r, 'coaching')));
});

const binding = { runId: '901', attempt: 1, orchestrationSha: SOURCE, servedSha: SERVED };
/** Same-run receipts for every planned leg: ordinary legs with every reviewed row, coaching legs with their leg verdict. */
function receiptsFor(plan, over = {}) {
    const cat = selectionCatalog().catalog;
    return plan.legs.map(id => {
        const rows = hasEvaluatedRowAdapter(id) ? Object.fromEntries(cat.legs[id].tests.map(t => [t.split('::')[1], 'PASS'])) : undefined;
        return { binding, id, scope: 'deployed-product', executed: true, outcome: 'PASS', cleanupVerified: true, reason: 'named-browser-check-observed',
            ...(rows ? { rows } : {}), ...provenRows(id), ...(over[id] ?? {}) };
    });
}

test('report: a diagnostic PASS is diagnostic only: never fullPass, never 23/23, labelled on the run page', () => {
    for (const [legs, id, requests, coaching, ordinary] of [[COACHING_4, 'coaching-4', 4, [], ['J1.a', 'J1.b', 'J1.d', 'J4.a', 'J5.c', 'J6']],
        [COACHING_11, 'coaching-11', 11, ['J3.a', 'J3.b'], []]]) {
        const plan = planned(failedLegs(legs));
        const report = buildHostedNightlyReport({ binding, receipts: receiptsFor(plan), plan });
        const sel = report.selection;
        assert.equal(sel.verdict, 'PASS');
        assert.equal(sel.fullPass, false);
        assert.equal(sel.qualification, 'diagnostic-failed-legs');
        assert.equal(sel.scope, 'subset');
        assert.deepEqual([sel.diagnostic.rerunOf, sel.diagnostic.selection, sel.diagnostic.report],
            [RERUN_OF, id, { artifactDigest: REPORT.artifactDigest, headSha: HEAD_21EE, attempt: 1 }]);
        assert.equal(sel.diagnostic.quota.coachingRequests, requests);
        for (const leg of coaching) assert.deepEqual(sel.parents[leg], { status: 'PASS', reason: 'evaluated-pass', launched: true }, leg);
        for (const leg of ordinary) assert.equal(sel.parents[leg].reason, 'every-required-subtest-passed', leg);
        assert.equal(report.plannedExecution.executionComplete, false, 'a subset: never a full execution');
        // Underneath, the plan's own reconciliation of every planned leg passing is a subset pass, never a full one.
        const results = plan.legs.map(leg => ({ runId: '901', attempt: 1, leg, outcome: 'PASS', cleanup: 'complete' }));
        assert.deepEqual([selector.reconcile(plan, results).outcome, selector.reconcile(plan, results).fullPass], ['PASS', false]);
        const md = renderHostedNightlySummary(report);
        assert.match(md, /Diagnostic failed-legs verdict \(never 23\/23\): PASS/);
        assert.match(md, /Diagnostic rerun of the failed legs of run 51804393186: a diagnostic result only\. It is never 23\/23/);
        assert.doesNotMatch(md, /Nightly verdict: PASS/);
    }
});

test('report: coaching legs keep their strict leg verdict; an ordinary leg still needs every row; cleanup unproven is INVALID', () => {
    const plan = planned(failedLegs(COACHING_4));
    const plan11 = planned(failedLegs(COACHING_11));
    const v = (over, jobResults, p = plan) => buildHostedNightlyReport({ binding, receipts: receiptsFor(p, over), plan: p, jobResults }).selection;
    const failA = v({ 'J1.a': { outcome: 'FAIL' } });
    assert.deepEqual([failA.verdict, failA.failed], ['FAIL', ['J1.a']]);
    // J1.a and J1.b also need each of their planned rows (planned-checks.cjs): a leg PASS with one row missing, held or failed, or with no
    // usable row results, is not a pass, and the other leg keeps its own.
    const { plannedRows } = provenRows('J1.a'), [first] = Object.keys(plannedRows);
    for (const [why, value, status] of [['no results', undefined, 'NOT_SET'], ['a row missing', { ...plannedRows, [first]: { result: 'NOT_PROVEN', reason: 'row-not-recorded' } }, 'NOT_SET'],
        ['a row held', { ...plannedRows, [first]: { result: 'NOT_PROVEN', reason: 'check-held' } }, 'NOT_SET'], ['a row failed', { ...plannedRows, [first]: { result: 'FAIL', reason: 'check-failed' } }, 'FAIL'],
        ['malformed results', { [first]: { result: 'PASS' } }, 'NOT_SET']]) {
        const sel = v({ 'J1.a': { plannedRows: value } });
        assert.notEqual(sel.verdict, 'PASS', why);
        assert.deepEqual([sel.parents['J1.a'].status, sel.parents['J1.b'].status], [status, 'PASS'], why);
    }
    const heldB = v({ 'J3.b': { outcome: 'HOLD' } }, undefined, plan11);
    assert.equal(heldB.verdict, 'NOT_SET');
    assert.equal(heldB.parents['J3.b'].status, 'NOT_SET');
    const dirty = v({ 'J1.a': { cleanupVerified: false }, 'J1.b': { cleanupVerified: false } });
    assert.equal(dirty.verdict, 'INVALID');
    assert.deepEqual(dirty.invalid, [{ leg: 'J1.a', reason: 'cleanup-unproven' }, { leg: 'J1.b', reason: 'cleanup-unproven' }]);
    assert.equal(dirty.fullPass, false);
    // An ordinary leg passing with a missing row is not a pass (same rule as every subset).
    const cat = selectionCatalog().catalog;
    const rows = Object.fromEntries(cat.legs['J1.d'].tests.slice(1).map(t => [t.split('::')[1], 'PASS']));
    const missing = v({ 'J1.d': { rows } });
    assert.equal(missing.parents['J1.d'].status, 'NOT_SET');
    assert.equal(missing.verdict, 'NOT_SET');
    // A coaching job that never ran makes the run INVALID with the leg named.
    const skipped = buildHostedNightlyReport({ binding, receipts: receiptsFor(plan11).filter(r => !r.id.startsWith('J3.a')), plan: plan11,
        jobResults: { 'coaching-j3-a': 'skipped' } }).selection;
    assert.equal(skipped.verdict, 'INVALID');
    assert.deepEqual(skipped.invalid, [{ leg: 'J3.a', reason: 'job-skipped' }]);
});

test('ordinary subsets report exactly as before: subset-only qualification, no diagnostic field', () => {
    const plan = planned(record({ mode: 'custom', ids: ['J4.a'] }, ['J4.a']));
    const sel = buildHostedNightlyReport({ binding, receipts: receiptsFor(plan), plan }).selection;
    assert.deepEqual([sel.verdict, sel.qualification, sel.fullPass, Object.hasOwn(sel, 'diagnostic')], ['PASS', 'subset-only', false, false]);
});

test('prior cleanup admission is unchanged: J1 left unproven by 51804393186 refuses every later run, a failed-legs one included', () => {
    const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-25T03:00:00Z', runId: RERUN_OF, attempt: 1,
        sourceSha: SOURCE, servedSha: SERVED, policyDigest: '1'.repeat(64) };
    const legs = Object.fromEntries(REQUIRED.map(id => [id, { mayHaveLaunched: true, cleanup: id === 'J1.a' || id === 'J1.b' ? 'unproven' : 'complete' }]));
    const cleanup = { schema: 'speaksharp-nightly-cleanup/v1', slot: claim.slot, runId: RERUN_OF, attempt: 1, sourceSha: SOURCE, servedSha: SERVED, legs };
    const key = `2026-12-25-run-${RERUN_OF}`;
    const files = { [`occurrence/${key}.json`]: claim, [`cleanup/${key}.json`]: cleanup };
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-25', files }),
        { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: key, leg: 'J1.a' });
    // Only bound recoveries for BOTH legs clear it; one alone still refuses.
    const rec = (leg) => ({ schema: 'speaksharp-nightly-recovery/v1', slot: claim.slot, runId: RERUN_OF, attempt: 1, sourceSha: SOURCE,
        servedSha: SERVED, leg, outcome: 'cleared' });
    assert.equal(priorCleanupAdmission({ baselineDate: '2026-12-25', files: { ...files, [`recovery/${key}/J1.a.json`]: rec('J1.a') } }).leg, 'J1.b');
    assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-25',
        files: { ...files, [`recovery/${key}/J1.a.json`]: rec('J1.a'), [`recovery/${key}/J1.b.json`]: rec('J1.b') } }), { admitted: true, checked: 1 });
    // A recovery that did not clear (bound, same leg, any other outcome) still refuses.
    for (const outcome of ['failed', 'pending', 'partial'])
        assert.deepEqual(priorCleanupAdmission({ baselineDate: '2026-12-25',
            files: { ...files, [`recovery/${key}/J1.a.json`]: rec('J1.a'), [`recovery/${key}/J1.b.json`]: { ...rec('J1.b'), outcome } } }),
        { admitted: false, reason: 'nightly-prior-cleanup-unproven', slot: key, leg: 'J1.b' }, outcome);
    // The admission order is unchanged: prior cleanup is decided before any claim, for this mode as for every run.
    const src = fs.readFileSync(path.join(__dirname, '../prepare-hosted-browser-admission.cjs'), 'utf8');
    assert.ok(src.indexOf('const prior=await admitAfterPriorCleanup({api,env});') < src.indexOf('const prepared=await prepareBrowserAuthority('));
    assert.match(src, /if\(!prior\.admitted\)return out\(prior\.reason\);/);
    // A failed-legs night's own record is judged against exactly its plan's legs, like any subset.
    const plan = planned(failedLegs(COACHING_4, {}));
    assert.deepEqual(selector.expectedLegsFor({ ...claim, runId: '901' }, plan), [...COACHING_4].sort());
    const fakeClaim = { ...claim, runId: '901', slot: '2026-12-26T03:00:00Z' };
    const jobs = plan.runs.map(r => ({ job: r.job, legs: r.legs, admitted: true, jobResult: 'failure', bytes: null, testStep: 'failure', kind: 'x' }));
    const built = buildCleanupRecord({ claim: fakeClaim, jobs, plan });
    assert.deepEqual(Object.keys(built.legs).sort(), [...COACHING_4].sort());
    assert.ok(Object.values(built.legs).every(s => s.cleanup === 'unproven'));
});

test('generator: a v2 approval pins one reviewed selection and its report identity; the issuer plans exactly it', () => {
    for (const [legs, authorized] of [[['J6', 'J1.b', 'J1.a', 'J5.c', 'J4.a', 'J1.d'], [...COACHING_4].sort()], [['J3.b', 'J3.a'], COACHING_11]])
        assert.deepEqual(failedLegsSelection({ legs, rerunOf: RERUN_OF }),
            { request: { mode: 'failed-legs', legs: authorized, rerunOf: RERUN_OF, report: { ...REPORT } }, authorized });
    for (const bad of [{ legs: [], rerunOf: RERUN_OF }, { legs: ['J1.a', 'J1.a'], rerunOf: RERUN_OF }, { legs: ['J1.a::x'], rerunOf: RERUN_OF }, { legs: ['J1.a'] }])
        assert.throws(() => failedLegsSelection(bad), /failed-legs-selection-invalid/);
    for (const legs of [FAILED, ['J1.a', 'J1.b', 'J3.b'], ['J1.b'], ['J3.a']])
        assert.throws(() => failedLegsSelection({ legs, rerunOf: RERUN_OF }), /failed-legs-selection-not-reviewed/, legs.join(','));
    const selection = failedLegsSelection({ legs: COACHING_11, rerunOf: RERUN_OF });
    const repo = 'relativityE/speaksharp', workflow = '.github/workflows/nightly-node.yml';
    const approval = (sel) => buildNightlyAuthorityFiles({ reviewedSource: { servedSha: SERVED, sourceSha: sha('e'), gitDiffSha256: 'c'.repeat(64) },
        orchestrationSha: SOURCE, stateRoot: sha('a'), domain: 'fixture.example.test', actorId: 37, nonce: 'f'.repeat(64),
        notBefore: '2026-12-26T08:10:00Z', notAfter: '2026-12-26T09:00:00Z', selection: sel }).files.get(FILES.manual);
    const run = { id: 4242, run_attempt: 1, event: 'workflow_dispatch', status: 'in_progress', head_branch: 'main', head_sha: SOURCE,
        path: workflow, repository: { full_name: repo }, head_repository: { full_name: repo }, actor: { id: 37 }, triggering_actor: { id: 37 },
        created_at: '2026-12-26T08:12:00Z' };
    const occurrence = (bytes) => verifyManualOccurrence({ run, inputs: { mode: 'full-once', approval_nonce: 'f'.repeat(64), expected_release_sha: SERVED },
        binding: { repo, workflow, ref: 'refs/heads/main', refProtected: true, attempt: 1, runId: '4242', checkoutSha: SOURCE, servedSha: SERVED },
        bytes, digest: createHash('sha256').update(bytes).digest('hex'), now: Date.parse('2026-12-26T08:13:00Z') });
    const bytes = approval(selection);
    assert.ok(bytes.length <= 8192);
    const ok = occurrence(bytes);
    assert.equal(ok.admitted, true, ok.reason);
    const plan = nightlyPlan(ok.occurrence, SERVED);
    assert.equal(plan.admitted, true, plan.reason);
    assert.deepEqual([plan.plan.legs, plan.plan.diagnostic, plan.plan.rerunOf, plan.plan.rerunReport, plan.plan.reviewedSelection],
        [COACHING_11, 'failed-legs', RERUN_OF, REPORT, { id: 'coaching-11', coachingRequests: 11 }]);
    // Hand-built approvals the generator refuses to make are refused at the plan: nothing is reserved.
    const hand = (request) => nightlyPlan(occurrence(approval({ request, authorized: [...request.legs].sort() })).occurrence, SERVED).reason;
    assert.equal(hand({ mode: 'failed-legs', legs: ['J1.b'], rerunOf: RERUN_OF, report: { ...REPORT } }), 'nightly-plan-selection-failed-legs-prerequisite-missing');
    assert.equal(hand({ mode: 'failed-legs', legs: FAILED, rerunOf: RERUN_OF, report: { ...REPORT } }), 'nightly-plan-selection-failed-legs-not-reviewed');
    assert.equal(hand({ mode: 'failed-legs', legs: COACHING_11, rerunOf: RERUN_OF, report: { ...REPORT, attempt: 2 } }),
        'nightly-plan-selection-failed-legs-report-identity-mismatch');
    assert.equal(hand({ mode: 'failed-legs', legs: COACHING_11, rerunOf: RERUN_OF }), 'nightly-plan-selection-failed-legs-request-invalid');
});

test('workflow: the issuer labels a failed-legs plan and the verdict step prints its qualification', () => {
    const yml = fs.readFileSync(path.join(__dirname, '../../../../.github/workflows/nightly-node.yml'), 'utf8');
    assert.match(yml, /if jq -e '\.planDiagnostic == "failed-legs"' "\$out" >\/dev\/null; then/);
    assert.match(yml, /never 23\/23, never release evidence\./);
    assert.match(yml, /qualification="\$\(jq -er '\.selection\.qualification \| select\(\. == "nightly-full" or \. == "subset-only" or \. == "diagnostic-failed-legs"\)'/);
    // The verdict step still fails on anything but PASS, and every leg job still gates on plan membership.
    assert.match(yml, /if \[ "\$verdict" != "PASS" \]; then/);
    for (const job of ['coaching-j1', 'coaching-j3-a', 'coaching-j3-b', 'ordinary-j1-d']) assert.ok(yml.includes(`\n  ${job}:\n`), job);
});

test("J5.c selected: its isolated checks are planned, their own stack job runs, and the report reads them for J5.c only", () => {
    const plan = planned(failedLegs(COACHING_4));
    for (const id of ['J5.c::late-retry-save-saves-once', 'J5.c::never-return-take-keeps-nothing-past-its-keep']) assert.ok(plan.tests.includes(id), id);
    // The stack job's gate is plan membership alone (the issuer's plan_legs is the plan's legs), never full scope.
    const yml = fs.readFileSync(path.join(__dirname, '../../../../.github/workflows/nightly-node.yml'), 'utf8');
    const job = (name) => { const m = yml.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z0-9-]+:\\n)`)); assert.ok(m, name); return m[1]; };
    const stack = job('local-j5c-retention');
    const gate = stack.match(/\n    if: \$\{\{ (.*) \}\}\n/)[1];
    assert.equal(gate, "needs.reviewed-browser-issuer.outputs.run_mode == 'full-once' && needs.reviewed-browser-issuer.outputs.admitted == 'true' && " +
        "contains(fromJSON(needs.reviewed-browser-issuer.outputs.plan_legs), 'J5.c')");
    assert.match(stack, /\n    needs: \[reviewed-browser-issuer\]\n/);
    assert.match(stack, /uses: \.\/\.github\/workflows\/nightly-local-retention-stack\.yml/);
    assert.match(job('nightly-journey-report'), /\n      - local-j5c-retention\n/);
    assert.match(yml, /plan_legs="\$\(jq -ec '\.planLegs /);
    assert.match(fs.readFileSync(path.join(__dirname, '../prepare-hosted-browser-admission.cjs'), 'utf8'), /planLegs:\[\.\.\.plan\.plan\.legs\]/);
    const runs = (legs) => gate.includes(`'J5.c'`) && legs.includes('J5.c');
    assert.equal(runs(plan.legs), true);
    assert.equal(runs(planned(failedLegs(COACHING_11)).legs), false);
    // Not run, or run without its own teardown proven: J5.c is INVALID, named; outside the plan the same note changes nothing.
    for (const reason of ['isolated-checks-not-run', 'isolated-checks-cleanup-unproven']) {
        const sel = buildHostedNightlyReport({ binding, receipts: receiptsFor(plan), plan, execution: { checksNotRun: [{ leg: 'J5.c', reason }] } }).selection;
        assert.deepEqual([sel.verdict, sel.invalid, sel.fullPass], ['INVALID', [{ leg: 'J5.c', reason }], false], reason);
    }
    const noJ5c = planned(failedLegs(COACHING_11));
    const sel = buildHostedNightlyReport({ binding, receipts: receiptsFor(noJ5c), plan: noJ5c,
        execution: { checksNotRun: [{ leg: 'J5.c', reason: 'isolated-checks-not-run' }] } }).selection;
    assert.deepEqual([sel.verdict, sel.invalid, sel.qualification], ['PASS', [], 'diagnostic-failed-legs']);
});

test('the full nightly and ordinary-only subsets keep their exact plan digests (each binds the whole catalog, so a new row changes them all)', () => {
    const digest = (request, authorized) => planned(record(request, authorized)).digest;
    assert.equal(digest(null), '9e0530aa770ac2db71239a43f743369375b1b94f52f842732450cab832d1bd35');
    for (const [ids, want] of [[['J4.a'], 'bbc38868f0a564baffcecd3f09483016dd7c4e5cb5abc2d6359995256a7869e9'],
        [['J4.a', 'J5.c', 'J6'], 'df8ee48dc9dd590b5d51913e96603a94c1c52f3db966a8079762a47f9b91984e'],
        [['J4.a', 'J5.c', 'J6', 'J1.d'], '30525cadfc571cc9ea67dffcacd423707696eee2151bee85d575ee3849e970a9']])
        assert.equal(digest({ mode: 'custom', ids }, ids), want, ids.join('+'));
    assert.equal(planned(record(null)).tests.length, 305);
});

test('Dec 30: the four legs of 52797861259 that did not pass plan exactly, on their full subtests and reviewed requests', () => {
    const loaded = ref.loadReference(DEC30_RUN);
    assert.equal(loaded.ok, true);
    assert.deepEqual(ref.referenceIdentity(loaded), DEC30_REPORT);
    assert.deepEqual(loaded.reference.legVerdicts, { 'J1.f': 'NOT RUN', 'J3.a': 'FAIL', 'J3.b': 'FAIL', 'J7.d': 'NOT RUN' });
    const plan = planned(dec30()), full = planned(record(null));
    assert.deepEqual([plan.scope, plan.diagnostic, plan.rerunOf, plan.legs, plan.reviewedSelection],
        ['subset', 'failed-legs', DEC30_RUN, DEC30_LEGS, { id: 'deletion-coaching-11', coachingRequests: 11 }]);
    assert.deepEqual(plan.rerunReport, DEC30_REPORT);
    // The same runs and the same subtests as the full nightly plans for these legs: nothing custom.
    const bare = ({ coaching: _coaching, ...run }) => run;
    assert.deepEqual(plan.runs.map(bare), full.runs.filter(r => r.legs.some(l => DEC30_LEGS.includes(l))).map(bare));
    assert.deepEqual(plan.runs.map(r => [r.job, r.legs]).sort(), [['coaching-j3-a', ['J3.a']], ['coaching-j3-b', ['J3.b']], ['sandbox-deletion', ['J1.f', 'J7.d']]]);
    assert.deepEqual([...plan.tests].sort(), full.tests.filter(t => DEC30_LEGS.includes(t.split('::')[0])).sort());
    assert.deepEqual(diag.failedLegsQuota(plan.runs).coachingRequests, 11);
    // The generator builds the same request, and nothing smaller, larger or for the other run.
    assert.deepEqual(failedLegsSelection({ legs: [...DEC30_LEGS].reverse(), rerunOf: DEC30_RUN }).authorized, DEC30_LEGS);
    for (const legs of [['J1.f', 'J7.d'], ['J3.a', 'J3.b'], ['J3.a'], [...DEC30_LEGS, 'J6'], [...DEC30_LEGS, 'J2']]) {
        const r = dec30(legs);
        assert.deepEqual([r.state, r.reason, r.plan], ['REFUSED', 'selection-failed-legs-not-reviewed', null], legs.join(','));
    }
    for (const legs of [['J1.f', 'J3.a', 'J3.b'], ['J3.a', 'J3.b', 'J7.d']])
        assert.equal(dec30(legs).reason, 'selection-failed-legs-prerequisite-missing', legs.join(','));
    // Only J1.f's journey-order need of J1.e is left out; the pair of its job, and every real need, stays required.
    assert.deepEqual(selector.ORDER_ONLY_NEEDS, { 'J1.f': ['J1.e'] });
    assert.deepEqual(selectionCatalog().catalog.legs['J1.f'].needs, ['J1.e'], 'the catalog, and so every other plan, is unchanged');
    assert.equal(failedLegs(DEC30_LEGS).state, 'REFUSED', 'the older run never selects these legs');
    assert.equal(dec30(DEC30_LEGS, { report: { ...REPORT } }).reason, 'selection-failed-legs-report-identity-mismatch');
    // NOT RUN is accepted for J1.f and J7.d of this one selection only: never for another leg, or in the older selections.
    assert.deepEqual([ref.NOT_PASSED, ref.REVIEWED_SELECTIONS.map(x => x.notRun)], [['FAIL', 'HOLD', 'INVALID'], [undefined, undefined, ['J1.f', 'J7.d']]]);
    const verdictIn = (run, leg, verdict, legs, report) => {
        const bytes = Buffer.from(JSON.stringify({ ...ref.loadReference(run).reference, legVerdicts: { ...ref.loadReference(run).reference.legVerdicts, [leg]: verdict } }));
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        return ref.resolveReviewedRerun({ rerunOf: run, legs, report: { ...report, referenceSha256: sha256 } }, { read: () => bytes, pins: { [run]: { file: 'x', sha256 } } });
    };
    assert.equal(verdictIn(DEC30_RUN, 'J3.a', 'FAIL', DEC30_LEGS, DEC30_REPORT).ok, true);
    for (const [run, leg, verdict, legs, report] of [[DEC30_RUN, 'J3.a', 'NOT RUN', DEC30_LEGS, DEC30_REPORT], [DEC30_RUN, 'J3.b', 'NOT RUN', DEC30_LEGS, DEC30_REPORT],
        [DEC30_RUN, 'J1.f', 'PASS', DEC30_LEGS, DEC30_REPORT], [RERUN_OF, 'J6', 'NOT RUN', COACHING_4, REPORT], [RERUN_OF, 'J3.b', 'NOT RUN', COACHING_11, REPORT]]) {
        const r = verdictIn(run, leg, verdict, legs, report);
        assert.deepEqual([r.ok, r.reason, r.leg, r.verdict], [false, 'selection-failed-legs-leg-not-failed-in-report', leg, verdict], `${leg} ${verdict}`);
    }
});

test('Dec 30 report: the deletion legs keep the full nightly\'s sandbox verdict; not run, failed or no teardown proof is never a pass', () => {
    const plan = planned(dec30());
    const at = (over = {}, drop = [], jobResults) => {
        const receipts = receiptsFor(plan, { 'J1.f': { scope: 'stripe-test-mode-sandbox', ...over }, 'J7.d': { scope: 'stripe-test-mode-sandbox', ...over } })
            .filter(r => !drop.includes(r.id));
        return buildHostedNightlyReport({ binding, receipts, plan, jobResults }).selection;
    };
    const ok = at();
    assert.deepEqual([ok.verdict, ok.fullPass, ok.qualification, ok.legs], ['PASS', false, 'diagnostic-failed-legs', DEC30_LEGS]);
    for (const leg of DEC30_LEGS) assert.deepEqual(ok.parents[leg], { status: 'PASS', reason: 'evaluated-pass', launched: true }, leg);
    const failed = at({ outcome: 'FAIL' });
    assert.deepEqual([failed.verdict, failed.failed], ['FAIL', ['J1.f', 'J7.d']]);
    const dirty = at({ cleanupVerified: false });
    assert.deepEqual([dirty.verdict, dirty.invalid.map(x => [x.leg, x.reason])], ['INVALID', [['J1.f', 'cleanup-unproven'], ['J7.d', 'cleanup-unproven']]]);
    // Exactly what 52797861259 left: the job failed and no deletion was read.
    const again = at({}, ['J1.f', 'J7.d'], { 'sandbox-deletion': 'failure', 'coaching-j3-a': 'success', 'coaching-j3-b': 'success' });
    assert.deepEqual([again.verdict, again.invalid.map(x => [x.leg, x.reason])],
        ['INVALID', [['J1.f', 'launched-no-execution-receipt'], ['J7.d', 'launched-no-execution-receipt']]]);
});
