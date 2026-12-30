import { describe, it, expect } from 'vitest';
import { acceptBaseOnlyAudit, acceptEngineeringAudit, verifyBaseOnlyEngineering } from '../../scripts/lib/ciBaseOnlyEvidence.mjs';
import { READY_REUSE_REQUIRED } from '../../scripts/lib/ciReadyReuseRun.mjs';

const sha = n => n.repeat(40);
const repository = 'relativityE/speaksharp';
const repo = { full_name: repository };
const head = sha('1'), base = sha('2'), checkout = sha('3'), tree = sha('4');
const date = '2026-12-17T03:10:00Z', completed = '2026-12-17T03:15:00Z';
const digest = 'sha256:' + 'f'.repeat(64);
const prior = { id: 41, run_attempt: 1, head_sha: head, event: 'pull_request',
    path: '.github/workflows/ci.yml', repository: repo, head_repository: repo, status: 'completed',
    conclusion: 'failure', created_at: date, run_started_at: date, updated_at: completed,
    pull_requests: [{ number: 2203, head: { sha: head }, base: { sha: base, ref: 'main' } }] };
const pull = { number: 2203, state: 'open', draft: false, head: { sha: head, repo },
    base: { sha: base, ref: 'main', repo } };
const current = { ...prior, id: 42, created_at: completed, status: 'in_progress', conclusion: null };

function fixture() {
    const f = {
        source: structuredClone(prior), current: structuredClone(current), pull: structuredClone(pull),
        jobs: [...READY_REUSE_REQUIRED, 'exact-head-review-qualification', 'merge-qualification'].map((name, index) => ({
            id: index + 1, name, run_id: 41, run_attempt: 1, head_sha: head, status: 'completed',
            started_at: date, completed_at: completed, conclusion: name.endsWith('qualification') ? 'failure' : 'success',
        })),
        origin: { schemaVersion: 1, comparisonBase: base, originatingCi: { runId: '41', runAttempt: '1', commit: checkout },
            qualityProvenance: { source: 'github-actions', runId: '41', runAttempt: '1', commit: checkout, tree } },
        checkoutCommit: { sha: checkout, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] },
    };
    f.verify = (opts = {}) => verifyBaseOnlyEngineering({
        repository, eventName: 'pull_request', event: { action: 'ready_for_review', pull_request: pull }, checkoutHead: checkout,
        currentRunId: 42, readReadyTree: (_root, b, h, c) => b === base && h === head && c === checkout ? f.readyTree ?? tree : null,
        readArtifact: async args => {
            expect(args).toEqual({ runId: 41, artifactId: 20, digest });
            return f.origin;
        },
        read: async path => {
            if (path.endsWith('/pulls/2203')) return f.pull;
            if (path.includes('/actions/workflows/')) {
                const workflow_runs = [f.source, f.current, ...(f.additional ?? [])];
                return { workflow_runs, total_count: workflow_runs.length };
            }
            if (path.endsWith('/attempts/1')) return f.source;
            if (path.includes('/jobs?')) return { jobs: f.jobs, total_count: f.jobs.length };
            if (path.includes('/artifacts?')) return { total_count: 1, artifacts: [{ name:'ci-metrics', id:20,
                expired:false, size_in_bytes:1200, digest, workflow_run:{id:41, head_sha:head} }] };
            if (path.endsWith('/git/commits/' + checkout)) return f.checkoutCommit;
            if (path.endsWith('/git/commits/' + head)) return { sha:head, tree:{sha:f.headTree ?? tree} };
            if (path.includes('/contents/')) return { sha: path.endsWith(head) ? f.workflow ?? sha('5') : sha('5') };
            if (path.endsWith('/actions/runs/41')) return f.source;
            throw new Error(path);
        },
        ...opts,
    });
    return f;
}

describe('Ready reuses only immutable engineering evidence', () => {
    it('accepts engineering that ended red solely for pending review, without treating the review as satisfied', async () => {
        const result = await fixture().verify();
        expect(result).toMatchObject({ eligible:true, kind:'verified-ready-engineering-reuse',
            target:{head,base,checkoutHead:checkout}, source:{head,base,runId:41,attempt:1,artifactId:20,artifactDigest:digest} });
        expect(result.reviewHead).toBeUndefined();
        const proof = { ...result, runId:'42', runAttempt:'1' };
        const env = { GITHUB_REPOSITORY:repository, GITHUB_EVENT_NAME:'pull_request', PR_ACTION:'ready_for_review',
            PR_NUMBER:'2203', GITHUB_RUN_ID:'42', GITHUB_RUN_ATTEMPT:'1', PR_HEAD_SHA:head, PR_BASE_SHA:base, GITHUB_SHA:checkout };
        expect(acceptBaseOnlyAudit(proof,env)).toBe(true);
        expect(acceptBaseOnlyAudit(proof,{...env,PR_ACTION:'synchronize'})).toBe(false);
        expect(acceptBaseOnlyAudit(proof,{...env,PR_BASE_SHA:sha('7')})).toBe(false);
    });
    it('reuses the proven integration tree even when the PR head alone lacks a base-only change', async () => {
        const f = fixture();
        f.headTree = sha('8');
        expect(await f.verify()).toMatchObject({ eligible:true, source:{ tree }, target:{ head, base, checkoutHead:checkout } });
    });
    it.each([
        ['engineering failed', f => { f.jobs.find(j => j.name === 'quality').conclusion = 'failure'; }, 'ready-prior-engineering-check-not-green'],
        ['missing shard', f => { f.jobs = f.jobs.filter(j => j.name !== 'unit-shard-5'); }, 'ready-prior-engineering-check-not-green'],
        ['newer failed run', f => { f.additional = [{ ...prior, id:43, created_at:completed }]; }, 'ready-run-history-unverified'],
        ['different original base', f => { f.origin.comparisonBase = sha('7'); }, 'prior-origin-identity-mismatch'],
        ['different merge tree', f => { f.checkoutCommit.tree.sha = sha('8'); }, 'prior-integration-checkout-not-exact'],
        ['different current integration tree', f => { f.readyTree = sha('8'); }, 'prior-integration-checkout-not-exact'],
        ['different prior integration parent', f => { f.checkoutCommit.parents[0].sha = sha('8'); }, 'prior-integration-checkout-not-exact'],
        ['candidate-edited workflow', f => { f.workflow = sha('9'); }, 'prior-workflow-not-trusted'],
    ])('fails closed when %s', async (_, change, reason) => {
        const f = fixture(); change(f);
        expect(await f.verify()).toEqual({ eligible:false, reason });
    });
});

describe('reopening reuses only the exact prior fully successful run', () => {
    const reopen = { event: { action:'reopened', pull_request:pull } };
    const green = () => {
        const f = fixture();
        f.source.conclusion = 'success';
        f.jobs.forEach(job => { job.conclusion = 'success'; });
        return f;
    };
    it('binds evidence to the reopened event; never treats old reviews as current', async () => {
        const result = await green().verify(reopen);
        expect(result).toMatchObject({ eligible:true, kind:'verified-reopened-engineering-reuse',
            target:{head,base,checkoutHead:checkout}, source:{head,base,runId:41,attempt:1} });
        expect(result.reviewHead).toBeUndefined();
        const proof = { ...result, runId:'42', runAttempt:'1' };
        const env = { GITHUB_REPOSITORY:repository, GITHUB_EVENT_NAME:'pull_request', PR_ACTION:'reopened',
            PR_NUMBER:'2203', GITHUB_RUN_ID:'42', GITHUB_RUN_ATTEMPT:'1', PR_HEAD_SHA:head, PR_BASE_SHA:base, GITHUB_SHA:checkout };
        expect(acceptBaseOnlyAudit(proof,env)).toBe(true);
        expect(acceptBaseOnlyAudit(proof,{...env,PR_ACTION:'ready_for_review'})).toBe(false);
        expect(acceptBaseOnlyAudit(proof,{...env,PR_HEAD_SHA:sha('7')})).toBe(false);
        expect(acceptBaseOnlyAudit(proof,{...env,PR_BASE_SHA:sha('7')})).toBe(false);
    });
    it.each([
        ['prior incomplete review', f => { f.source.conclusion = 'failure'; }, 'prior-exact-full-run-not-green'],
        ['prior required engineering skipped', f => { f.jobs.find(j => j.name === 'quality').conclusion = 'skipped'; }, 'ready-prior-engineering-check-not-green'],
        ['later run superseded this one', f => { f.additional = [{ ...prior, id:43, created_at:completed }]; }, 'ready-run-history-unverified'],
        ['different base', f => { f.origin.comparisonBase = sha('7'); }, 'prior-origin-identity-mismatch'],
        ['different integration tree', f => { f.readyTree = sha('8'); }, 'prior-integration-checkout-not-exact'],
        ['workflow changed', f => { f.workflow = sha('9'); }, 'prior-workflow-not-trusted'],
    ])('refuses %s', async (_, change, reason) => {
        const f = green(); change(f);
        expect(await f.verify(reopen)).toEqual({ eligible:false, reason });
    });
});

it('the actual workflow report reuses Ready evidence, but the merge job still requires exact review', async () => {
    const { spawnSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const { default: yaml } = await import('js-yaml');
    const wf = yaml.load(readFileSync('.github/workflows/ci.yml','utf8'));
    expect(wf.jobs.scope.steps.find(step => step.id === 'base_only').if).toContain("github.event.action == 'ready_for_review'");
    expect(wf.jobs.scope.steps.find(step => step.id === 'base_only').if).toContain("github.event.action == 'reopened'");
    const report = wf.jobs.report.steps.find(step => step.name === 'Enforce Selected Lane').run;
    const merge = wf.jobs['merge-qualification'].steps.find(step => step.name === 'Evaluate merge qualification (fail closed)').run;
    const proof = { ...await fixture().verify(), runId:'42', runAttempt:'1' };
    const env = { ...process.env, GITHUB_REPOSITORY:repository,GITHUB_EVENT_NAME:'pull_request',GITHUB_RUN_ID:'42',GITHUB_RUN_ATTEMPT:'1',
        PR_NUMBER:'2203',PR_HEAD_SHA:head,PR_BASE_SHA:base,GITHUB_SHA:checkout,PR_ACTION:'ready_for_review',
        SCOPE_RESULT:'success',FULL_REQUIRED:'true',DOCS_LANE:'false',QUALITY_RESULT:'skipped',UNIT_RESULT:'skipped',
        EDGE_RESULT:'skipped',BUILD_RESULT:'skipped',HEALTH_RESULT:'skipped',E2E_RESULT:'skipped',EVIDENCE_RESULT:'skipped',
        CORE_CI_REQUIRED:'true',DOMAIN_SCAN_REQUIRED:'true',DOMAIN_HOSTED_REQUIRED:'false',
        SCA_RESULT:'success',DOMAIN_SCAN_RESULT:'success',BASE_ONLY_PROOF:JSON.stringify(proof) };
    const run = (script, extra) => spawnSync('bash',['-c',script],{env:{...env,...extra},encoding:'utf8'});
    expect(run(report,{}).status).toBe(0);
    expect(run(report,{PR_ACTION:'synchronize'}).status).not.toBe(0);
    const results = review => JSON.stringify({ scope:{result:'success'}, 'review-qualification':{result:review} });
    expect(run(merge,{RESULTS:results('success')}).status).toBe(0);
    const refused = run(merge,{RESULTS:results('failure')});
    expect(refused.status).not.toBe(0);
});

it.each(['ready_for_review','reopened'])('a failed-only retry for %s may read the same scope receipt, never another run or a replaced scope', async action => {
    const f = fixture();
    if (action === 'reopened') {
        f.source.conclusion = 'success';
        f.jobs.forEach(job => { job.conclusion = 'success'; });
    }
    const proof = { ...await f.verify({ event:{ action,pull_request:pull } }), runId:'42', runAttempt:'1' };
    const env = { GITHUB_REPOSITORY:repository, GITHUB_EVENT_NAME:'pull_request', PR_ACTION:action,
        PR_NUMBER:'2203', GITHUB_RUN_ID:'42', GITHUB_RUN_ATTEMPT:'2', PR_HEAD_SHA:head, PR_BASE_SHA:base, GITHUB_SHA:checkout };
    const scope = { name:'scope', id:50, run_id:42, run_attempt:1, head_sha:head, status:'completed',
        conclusion:'success', started_at:date, completed_at:completed };
    const artifact = { id:51, name:'verified-base-only-evidence', expired:false,
        size_in_bytes:1500, digest, created_at:completed, workflow_run:{id:42,head_sha:head} };
    const attemptOne = { ...current, status:'completed', conclusion:'failure' };
    const attemptTwo = { ...current, run_attempt:2 };
    const retryCreated = new Date(Date.parse(completed) + 60_000).toISOString();
    const retryCompleted = new Date(Date.parse(completed) + 120_000).toISOString();
    const cases = [
        ['same inherited scope', {}, true],
        ['reissued job ID for inherited execution', { latest:{ ...scope,id:52,run_attempt:2,created_at:retryCreated } }, true],
        ['new scope', { latest:{...scope,id:52,run_attempt:2} }, false],
        ['scope reran in retry', { latest:{ ...scope,id:52,run_attempt:2,created_at:retryCreated,
            started_at:retryCreated,completed_at:retryCompleted } }, false],
        ['only the finish timestamp differs', { latest:{ ...scope,id:52,run_attempt:2,created_at:retryCreated,
            completed_at:retryCompleted } }, false],
        ['job was not reissued after the original scope completed', { latest:{ ...scope,id:52,run_attempt:2,created_at:date } }, false],
        ['reissued job reported on the wrong attempt', { latest:{ ...scope,id:52,run_attempt:3,created_at:retryCreated } }, false],
        ['unverified original scope', { old:{...scope,conclusion:'failure'} }, false],
        ['a failed engineering job in the latest attempt', { latestExtra:{ ...scope,id:53,name:'unit-coverage-merge',conclusion:'failure' } }, false],
        ['re-run source', { source:{...f.source,run_attempt:2} }, false],
        ['wrong lifecycle event', { environment:{...env,PR_ACTION:action === 'reopened' ? 'ready_for_review' : 'reopened'} }, false],
        ...(action === 'reopened' ? [['previously green reopened source is no longer successful', { source:{...f.source,conclusion:'failure'} }, false]] : []),
        ['another run', { environment:{...env,GITHUB_RUN_ID:'43'} }, false],
        ['changed proof', { archived:{ ...proof, checkout:sha('9') } }, false],
        ['copied artifact', { archive:{ ...artifact, workflow_run:{id:43,head_sha:head} } }, false],
        ['unrelated base movement', { pr:{ ...pull,base:{ ...pull.base,sha:sha('9') } } }, false],
    ];
    for (const [label, variant, expected] of cases) {
        const read = async path => {
            if (path.endsWith('/pulls/2203')) return variant.pr ?? pull;
            if (path.endsWith('/runs/42/attempts/1')) return attemptOne;
            if (path.endsWith('/runs/42')) return attemptTwo;
            if (path.includes('/attempts/1/jobs')) return { total_count:1, jobs:[variant.old ?? scope] };
            if (path.includes('/jobs?filter=latest')) {
                const jobs = [variant.latest ?? scope, ...(variant.latestExtra ? [variant.latestExtra] : [])];
                return { total_count:jobs.length, jobs };
            }
            if (path.includes('/artifacts?')) return { total_count:1, artifacts:[variant.archive ?? artifact] };
            if (path.endsWith('/runs/41')) return variant.source ?? f.source;
            throw Error(path);
        };
        const accepted = await acceptEngineeringAudit(proof,variant.environment ?? env,{ read,readArtifact:async()=>variant.archived??proof });
        expect({ label, accepted }).toEqual({ label, accepted:expected });
    }
});
