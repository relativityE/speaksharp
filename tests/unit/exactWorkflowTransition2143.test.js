// @vitest-environment node
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { expect, it } from 'vitest';
import { ENGINEERING_HOLD, evaluateEngineeringEvidence, fingerprintWorkflowTransition } from '../../scripts/ci-engineering-evidence.mjs';

const repository = 'relativityE/speaksharp';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const db = 'db-contract-matrix.yml';
const stt = 'stt-evidence.yml';
const required = ['scope', 'full-evidence', 'report', 'sca-osv', 'zero-reference scan',
    'deps-prep (U3 reviewed head)', 'cross-page-evidence'];
const dbJobs = [
    "ACL (PostgreSQL 15)",
    "ACL (PostgreSQL 16)",
    "ACL (PostgreSQL 17)",
    "ACL/path matrix (postgres:15)",
    "ACL/path matrix (postgres:16)",
    "ACL/path matrix (postgres:17)",
    "Current retention contract / PG15 NOSUPERUSER",
    "Current retention contract / PG16 NOSUPERUSER",
    "Current retention contract / PG17 NOSUPERUSER",
    "Deleted-account save-journal cleanup (native PostgreSQL)",
    "PostgREST contract (postgres:16)",
    "PostgREST contract (postgres:17)",
    "Share Feedback PostgREST (postgres:16)",
    "Share Feedback PostgREST (postgres:17)",
    "Supabase 17.6.1.155 main-at-cap-first-completion-140",
    "Supabase 17.6.1.155 main-at-cap-lease-139",
    "Supabase 17.6.1.155 main-coaching-retirement-129",
    "Supabase 17.6.1.155 main-completion-billing-129",
    "Supabase 17.6.1.155 main-completion-qualification-137",
    "Supabase 17.6.1.155 main-completion-settlement-136",
    "Supabase 17.6.1.155 main-feedback-fence-131",
    "Supabase 17.6.1.155 main-payment-wall-132",
    "Supabase 17.6.1.155 main-practice-privacy-133",
    "Supabase 17.6.1.155 main-repeat-tip-134",
    "Supabase 17.6.1.155 main-save-journal-cleanup-135",
    "Supabase 17.6.1.155 main-start-abandonment-130",
    "Supabase 17.6.1.155 main-take-crosses-expiry-138",
    "db push partial-apply (postgres:15)",
    "db push partial-apply (postgres:17)",
    "eight-item matrix (postgres:15)",
    "eight-item matrix (postgres:16)",
    "eight-item matrix (postgres:17)",
    "fifteen-item streak matrix (postgres:15)",
    "fifteen-item streak matrix (postgres:16)",
    "fifteen-item streak matrix (postgres:17)",
    "mode/tuple matrix (postgres:15)",
    "mode/tuple matrix (postgres:16)",
    "mode/tuple matrix (postgres:17)",
    "plpgsql_check RED/GREEN (postgres:17)",
    "policy (PostgreSQL 15)",
    "policy (PostgreSQL 16)",
    "policy (PostgreSQL 17)",
    "postgres-17-function-identity",
    "progress integrity matrix (postgres:15)",
    "progress integrity matrix (postgres:16)",
    "progress integrity matrix (postgres:17)",
    "scope",
    "snapshot identity/concurrency (postgres:15)",
    "snapshot identity/concurrency (postgres:16)",
    "snapshot identity/concurrency (postgres:17)",
    "trial/expiry/ACL (postgres:15)",
    "trial/expiry/ACL (postgres:16)",
    "trial/expiry/ACL (postgres:17)",
    "two-backend contention (postgres:15)",
    "two-backend contention (postgres:16)",
    "two-backend contention (postgres:17)"
];
const sttJobs = [
    "corpus-lane",
    "private-v2-production-worker-one-thread-request-config",
    "scope"
];
const foundRun = id => ({ id, head_sha: head, event: 'pull_request', status: 'completed', conclusion: 'success',
    created_at: '2026-12-09T21:00:00Z', pull_requests: [{ number: 2143,
        head: { sha: head }, base: { sha: base, ref: 'main' } }] });
const proof = (id, names) => ({ run: foundRun(id), complete: true,
    jobs: names.map(name => ({ name, conclusion: 'success' })) });
const sttProof = () => {
    const result = proof(29, sttJobs);
    result.jobs.push({ name: 'generate', conclusion: 'skipped' });
    return result;
};
const transition = () => ({
    repository, baseRepository: repository, headRepository: repository, baseRef: 'main',
    pr: 2143, workflowUnchanged: false, liveHeadSha: head, liveBaseSha: base, expectedHeadSha: head,
    headContainsBase: true, runsComplete: true, jobsComplete: true,
    workflowBlobs: {
        baseCi: 'e4cc6d7c378467e0a0fbc939b79396857736b4de',
        headCi: 'f054b2c5714b96ffbe1198f35e5f0969a3806ffe',
        baseReview: '9c948004790029105bf437058d8913ecf7439c40',
        headReview: '699708f084c07897913bc7dc0d999dabae4b072b',
    },
    changedPaths: { count: 187, sha256: '3c9a5c0946a6b11d7a4c8984b0c95747db40176217b14fe0b44a7e7149ede176' },
    runs: [foundRun(27)], jobsByRun: { 27: Object.fromEntries(required.map(name => [name, 'success'])) },
    supplemental: { [db]: proof(28, dbJobs), [stt]: sttProof() },
});

it('rule-only bootstrap qualifies unchanged workflows through ordinary evidence, without a self-admission', () => {
    const input = transition();
    input.pr = 9999;
    input.workflowUnchanged = true;
    input.workflowBlobs.headCi = input.workflowBlobs.baseCi;
    input.workflowBlobs.headReview = input.workflowBlobs.baseReview;
    input.runs[0].pull_requests[0].number = input.pr;
    delete input.changedPaths;
    delete input.supplemental;
    const decision = evaluateEngineeringEvidence(input);
    expect(decision).toEqual({ qualified: true, runId: 27, reasons: [] });
});

it('both changed workflows need the bounded authority plus all three exact proof lanes', () => {
    const input = transition();
    expect(evaluateEngineeringEvidence(input)).toMatchObject({ qualified: true, runId: 27,
        workflowTransition: { reviewWorkflowUnchanged: false, supplementalRuns: { [db]: 28, [stt]: 29 } } });
    delete input.changedPaths;
    expect(evaluateEngineeringEvidence(input)).toMatchObject({ qualified: false, reasons: [ENGINEERING_HOLD.WORKFLOW_MODIFIED] });
});

it.each([
    ['other PR', x => { x.pr++; }],
    ['other origin', x => { x.repository = 'other/project'; }],
    ['fork', x => { x.headRepository = 'other/project'; }],
    ['other base', x => { x.baseRef = 'topic'; }],
    ['moved head', x => { x.expectedHeadSha = base; }],
    ['missing head binding', x => { delete x.expectedHeadSha; }],
    ['base not contained', x => { x.headContainsBase = false; }],
    ['incomplete CI runs', x => { x.runsComplete = false; }],
    ['incomplete CI jobs', x => { x.jobsComplete = false; }],
    ['modified non-workflow evidence input', x => { x.changedPaths.sha256 = '0'.repeat(64); }],
    ['wrong file count', x => { x.changedPaths.count--; }],
    ...['baseCi', 'headCi', 'baseReview', 'headReview'].map(key => [key, x => { x.workflowBlobs[key] = head; }]),
    ['wrong CI event', x => { x.runs[0].event = 'workflow_dispatch'; }],
    ['wrong CI PR', x => { x.runs[0].pull_requests[0].number++; }],
    ['wrong CI run base', x => { x.runs[0].pull_requests[0].base.sha = head; }],
    ['no CI PR linkage', x => { x.runs[0].pull_requests = []; }],
    ['a newer failure', x => { x.runs.push({ ...foundRun(99), created_at: '2026-12-09T22:00:00Z', conclusion: 'cancelled' }); }],
    ['missing coverage-gated full evidence', x => { delete x.jobsByRun[27]['full-evidence']; }],
    ['SCA skipped', x => { x.jobsByRun[27]['sca-osv'] = 'skipped'; }],
    ['U3 failed', x => { x.jobsByRun[27]['cross-page-evidence'] = 'failure'; }],
    ['no disposable DB run', x => { delete x.supplemental[db]; }],
    ['DB not latest completed', x => { x.supplemental[db].run.status = 'in_progress'; }],
    ['DB error', x => { x.supplemental[db].run.conclusion = 'failure'; }],
    ['DB wrong event', x => { x.supplemental[db].run.event = 'workflow_dispatch'; }],
    ['DB wrong head', x => { x.supplemental[db].run.head_sha = base; }],
    ['DB wrong branch', x => { x.supplemental[db].run.pull_requests[0].base.ref = 'topic'; }],
    ['DB missing matrix job', x => { x.supplemental[db].jobs.pop(); }],
    ['DB duplicated matrix job', x => { x.supplemental[db].jobs[1].name = x.supplemental[db].jobs[0].name; }],
    ['DB renamed matrix job', x => { x.supplemental[db].jobs[1].name += '-different'; }],
    ['incomplete DB results', x => { x.supplemental[db].complete = false; }],
    ['STT skipped worker', x => { x.supplemental[stt].jobs[1].conclusion = 'skipped'; }],
    ['STT normalizer skipped row missing', x => { x.supplemental[stt].jobs.pop(); }],
    ['STT unrelated skipped row', x => { x.supplemental[stt].jobs.at(-1).name = 'different'; }],
    ['STT normalizer executed in PR evidence', x => { x.supplemental[stt].jobs.at(-1).conclusion = 'success'; }],
    ['STT normalizer row duplicated', x => { x.supplemental[stt].jobs.at(-1).name = x.supplemental[stt].jobs[0].name; }],
    ['STT normalizer failed', x => { x.supplemental[stt].jobs.at(-1).conclusion = 'failure'; }],
    ['DB jobs may not use the STT skip exception', x => { x.supplemental[db].jobs[1].conclusion = 'skipped'; }],

    ['STT stale base', x => { x.supplemental[stt].run.pull_requests[0].base.sha = head; }],
])('refuses %s without an engineering receipt', (_name, breakCase) => {
    const input = transition();
    breakCase(input);
    expect(evaluateEngineeringEvidence(input)).toMatchObject({ qualified: false });
    expect(evaluateEngineeringEvidence(input)).not.toHaveProperty('workflowTransition');
});

it('canonical delta pins old and new bytes, type, mode, and relative paths; common baseline files do not widen it', () => {
    const a = { path: 'a', mode: '100644', type: 'blob', sha: head };
    const b = { ...a, path: 'b', sha: base };
    const freshBase = { ...a, path: 'trusted-rule', sha: base };
    const tree = (...entries) => ({ truncated: false, tree: entries });
    const baseline = fingerprintWorkflowTransition(tree(a), tree(b));
    expect(baseline).toMatchObject({ count: 2 });
    expect(fingerprintWorkflowTransition(tree(freshBase, a), tree(b, freshBase))).toEqual(baseline);
    for (const mutation of [{ sha: head }, { mode: '100755' }, { path: 'c' }]) {
        expect(fingerprintWorkflowTransition(tree(a), tree({ ...b, ...mutation }))).not.toEqual(baseline);
    }
    expect(() => fingerprintWorkflowTransition({ ...tree(a), truncated: true }, tree(b))).toThrow(/incomplete/);
    expect(() => fingerprintWorkflowTransition(tree(a, a), tree(b))).toThrow(/ambiguous/);
    expect(() => fingerprintWorkflowTransition(tree({ ...a, type: 'tree' }), tree(b))).toThrow(/ambiguous/);
});

it('review and unresolved-thread qualification remain face-of-GitHub required, not a transition flag', () => {
    const trusted = parse(readFileSync('.github/workflows/review-qualification.yml', 'utf8'));
    const steps = trusted.jobs['review-lane-qualification'].steps;
    const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
    expect(checkout.with.ref).toBe('${{ github.event.repository.default_branch }}');
    expect(checkout.with['persist-credentials']).toBe(false);
    const review = steps.findIndex(step => step.run === 'node scripts/collect-review-qualification.mjs');
    expect(review).toBeGreaterThan(steps.findIndex(step => step.run === 'node scripts/ci-engineering-evidence.mjs'));
    expect(steps[review]['continue-on-error']).toBeUndefined();
    expect(steps.at(-1).if).toBe('${{ success() }}');
});
