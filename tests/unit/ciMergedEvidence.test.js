// @vitest-environment node
// Main may carry a merged pull request's own green CI only on its first push run and only for identical content.
// Every other case must run in full, and nothing downstream may mistake a carried job for an executed one.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { acceptEngineeringAudit } from '../../scripts/lib/ciBaseOnlyEvidence.mjs';
import { FULL_RUN_PATTERNS, MERGED_KIND, MERGED_SOURCE_JOBS, acceptMergedAudit, carriedWitness, verifyMergedEngineering } from '../../scripts/lib/ciMergedEvidence.mjs';
import { PROVEN_THROUGH } from '../../scripts/lib/fullRelease.mjs';
import { acquireManualSquashTrust } from '../../scripts/lib/releaseSquashTrust.mjs';
import { generateReleaseRecord, markdownReleaseRecord } from '../../scripts/lib/releaseDocumentationRecord.mjs';
import { validateReleaseRecordFile } from '../../scripts/lib/releaseRecordFile.mjs';
import { CARRIED_RELEASE_JOBS, CARRIED_SKIPPED_JOBS, REQUIRED_RELEASE_JOBS, qualifyExactMain } from '../../scripts/production-release-policy.mjs';

const id = n => String(n).repeat(40);
const REPO = 'relativityE/speaksharp', repo = { full_name: REPO }, CI = '.github/workflows/ci.yml';
const BEFORE = id(1), MERGED = id(2), HEAD = id(3), TESTED = id(4), TREE = id(5), OTHER = id(6);
const START = '2026-12-31T14:39:52Z', END = '2026-12-31T15:01:00Z';
const DIGEST = 'sha256:' + 'a'.repeat(64);
const FRESH = ['scope', 'report', 'sca-osv', 'zero-reference scan', 'hosted ALLOWED_ORIGIN read-only check',
    'build', 'exact-head-review-qualification', 'merge-qualification'];
const carriedFrom = { runId: 8, attempt: 1, headSha: HEAD, testedSha: TESTED };
const witnessStep = () => ({ name: `Carried evidence: ${carriedWitness(carriedFrom, MERGED)}`, status: 'completed', conclusion: 'success' });
const WITNESSES = ['scope', 'report', 'merge-qualification'];

function github() {
    const f = {
        main: MERGED,
        event: { ref: 'refs/heads/main', forced: false, created: false, deleted: false, before: BEFORE, after: MERGED, repository: repo },
        commits: {
            [MERGED]: { sha: MERGED, tree: { sha: TREE }, parents: [{ sha: BEFORE }] },
            [HEAD]: { sha: HEAD, tree: { sha: TREE }, parents: [{ sha: BEFORE }] },
            [TESTED]: { sha: TESTED, tree: { sha: TREE }, parents: [{ sha: BEFORE }, { sha: HEAD }] },
        },
        pulls: [{ number: 77, merged_at: '2026-12-31T15:03:21Z', merge_commit_sha: MERGED, base: { ref: 'main', repo }, head: { sha: HEAD, repo } }],
        compare: { status: 'ahead', behind_by: 0, base_commit: { sha: BEFORE }, merge_base_commit: { sha: BEFORE }, files: [{ filename: 'frontend/src/App.tsx' }] },
        prRun: { id: 8, run_attempt: 1, event: 'pull_request', head_sha: HEAD, path: CI, status: 'completed', conclusion: 'success',
            repository: repo, head_repository: repo, created_at: START, run_started_at: START, updated_at: END },
        prJobs: MERGED_SOURCE_JOBS.map((name, i) => ({ id: i + 1, name, run_id: 8, run_attempt: 1, head_sha: HEAD,
            status: 'completed', conclusion: 'success', started_at: START, completed_at: END,
            steps: [{ name: `Tested commit ${TESTED}`, status: 'completed', conclusion: 'success' }] })),
        artifacts: [{ id: 12, name: 'ci-metrics', expired: false, size_in_bytes: 1500, digest: DIGEST, workflow_run: { id: 8, head_sha: HEAD } }],
        origin: { schemaVersion: 1, comparisonBase: BEFORE, originatingCi: { runId: '8', runAttempt: '1', commit: TESTED },
            qualityProvenance: { source: 'github-actions', runId: '8', runAttempt: '1', commit: TESTED, tree: TREE } },
        mainRun: { id: 90, run_attempt: 1, head_sha: MERGED, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' },
        // What GitHub lists when a job-level condition is false (run 40986262266): one skipped record, the matrix name unfilled.
        mainJobs: [...FRESH.map(name => ({ name, status: 'completed', conclusion: 'success', steps: WITNESSES.includes(name) ? [witnessStep()] : [] })),
            ...CARRIED_SKIPPED_JOBS.map(name => ({ name, status: 'completed', conclusion: 'skipped' }))],
        reads: [],
    };
    f.prRuns = [f.prRun];
    f.read = async path => {
        f.reads.push(path);
        const p = path.replace(`/repos/${REPO}`, '');
        if (p === '/git/ref/heads/main') return { object: { sha: f.main } };
        if (p.startsWith('/git/commits/')) return f.commits[p.slice(13)];
        if (p === `/commits/${MERGED}/pulls?per_page=100`) return f.pulls;
        if (p === `/compare/${BEFORE}...${HEAD}`) return f.compare;
        if (p === `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${HEAD}&per_page=100`) {
            const runs = f.reads.filter(r => r === path).length > 1 ? f.prRunsLater ?? f.prRuns : f.prRuns;
            return { total_count: runs.length, workflow_runs: runs };
        }
        if (p.startsWith('/actions/workflows/ci.yml/runs?branch=main')) return { workflow_runs: [f.mainRun] };
        if (p === '/actions/runs/8/attempts/1') return f.prAttempt ?? f.prRun;
        if (p === '/actions/runs/8/attempts/1/jobs?per_page=100') return { total_count: f.prJobs.length, jobs: f.prJobs };
        if (p === '/actions/runs/8/artifacts?name=ci-metrics&per_page=100') return { total_count: f.artifacts.length, artifacts: f.artifacts };
        if (p === `/actions/runs/90/attempts/${f.mainRun.run_attempt}/jobs?per_page=100&page=1`) return { jobs: f.mainJobs };
        throw new Error(`unexpected read ${path}`);
    };
    f.local = { tree: TREE, parents: [BEFORE] };
    f.attempt = 1;
    f.verify = () => verifyMergedEngineering({ root: '.', repository: REPO, eventName: f.eventName ?? 'push', event: f.event, checkoutHead: MERGED,
        runAttempt: f.attempt, read: f.read, readCommit: () => f.local,
        readArtifact: async wanted => { expect(wanted).toEqual({ runId: 8, artifactId: 12, digest: DIGEST }); return f.origin; } });
    return f;
}
const PROOF = { eligible: true, kind: MERGED_KIND, repository: REPO, pr: 77,
    source: { head: HEAD, runId: 8, attempt: 1, checkoutHead: TESTED, tree: TREE, artifactId: 12, artifactDigest: DIGEST },
    target: { head: MERGED, before: BEFORE, tree: TREE } };

describe('main carries only the identical content an executed pull request run tested', () => {
    it('names the exact source run, tested integration commit and tree', async () => {
        expect(await github().verify()).toEqual(PROOF);
    });

    it.each([
        ['a direct push with no merged pull request', f => { f.pulls = []; }, 'merged-pr-unproven'],
        ['a pull request merged as another commit', f => { f.pulls[0].merge_commit_sha = OTHER; }, 'merged-pr-unproven'],
        ['a pull request merged into another branch', f => { f.pulls[0].base.ref = 'release'; }, 'merged-pr-unproven'],
        ['a fork', f => { f.pulls[0].head.repo = { full_name: 'someone/fork' }; }, 'merged-pr-unproven'],
        ['two pull requests for one merge', f => { f.pulls.push({ ...f.pulls[0], number: 78 }); }, 'merged-pr-unproven'],
        ['a forced push', f => { f.event.forced = true; }, 'not-an-ordinary-main-push'],
        ['another branch', f => { f.event.ref = 'refs/heads/other'; }, 'not-an-ordinary-main-push'],
        ['a manual run', f => { f.eventName = 'workflow_dispatch'; }, 'not-an-ordinary-main-push'],
        ['a checkout that is not the pushed commit', f => { f.event.after = OTHER; }, 'not-an-ordinary-main-push'],
        ['a re-run of all jobs', f => { f.attempt = 2; }, 'later-attempt-runs-in-full'],
        ['a push of several commits', f => { f.local.parents = [OTHER]; }, 'not-one-merge-on-previous-main'],
        ['a merge commit with two parents', f => { f.local.parents = [BEFORE, HEAD]; }, 'not-one-merge-on-previous-main'],
        ['a merged tree that is not the pull request head', f => { f.commits[HEAD].tree.sha = OTHER; }, 'merged-tree-differs'],
        ['a tested integration tree that differs although the head matches', f => { f.commits[TESTED].tree.sha = OTHER; }, 'tested-integration-tree-differs'],
        ['a source run that did not record its tested commit', f => { for (const j of f.prJobs) j.steps = []; }, 'tested-commit-unrecorded'],
        ['a source run whose job lists no steps', f => { for (const j of f.prJobs) delete j.steps; }, 'tested-commit-unrecorded'],
        ['an unfilled commit name', f => { for (const j of f.prJobs) j.steps[0].name = 'Tested commit ${{ github.sha }}'; }, 'tested-commit-unrecorded'],
        ['two recorded commits', f => { for (const j of f.prJobs) j.steps.push({ ...j.steps[0], name: `Tested commit ${OTHER}` }); }, 'tested-commit-unrecorded'],
        ['a failed commit check', f => { for (const j of f.prJobs) j.steps[0].conclusion = 'failure'; }, 'tested-commit-unrecorded'],
        ['a tested commit GitHub no longer has', f => { delete f.commits[TESTED]; }, 'tested-integration-tree-differs'],
        ['a receipt that names another tested commit', f => { f.origin.originatingCi.commit = f.origin.qualityProvenance.commit = OTHER; }, 'source-receipt-identity-mismatch'],
        ['a receipt that names another tree', f => { f.origin.qualityProvenance.tree = OTHER; }, 'tested-integration-tree-differs'],
        ['a tested commit built on an older main', f => { f.commits[TESTED].parents[0].sha = OTHER; }, 'tested-integration-tree-differs'],
        ['a tested commit of another head', f => { f.commits[TESTED].parents[1].sha = OTHER; }, 'tested-integration-tree-differs'],
        ['a head behind main', f => { f.compare = { ...f.compare, status: 'diverged', behind_by: 1 }; }, 'tested-head-not-on-previous-main'],
        ['a cut-off file list', f => { f.compare.files = Array(300).fill({ filename: 'a' }); }, 'changed-files-unproven'],
        ['a newer failed pull request run', f => { f.prRuns.push({ ...f.prRun, id: 9, conclusion: 'failure' }); }, 'source-run-not-green'],
        ['a newer unfinished pull request run', f => { f.prRuns.push({ ...f.prRun, id: 9, status: 'in_progress', conclusion: null }); }, 'source-run-not-green'],
        ['no pull request run left', f => { f.prRuns = []; }, 'source-run-list-incomplete'],
        ['a source run that was itself a reuse', f => { f.prJobs = f.prJobs.map(j => j.name === 'full-evidence' ? { ...j, conclusion: 'skipped' } : j); }, 'source-job-not-executed'],
        ['a missing browser shard', f => { f.prJobs = f.prJobs.filter(j => j.name !== 'e2e-shard-4'); }, 'source-job-not-executed'],
        ['a job from another attempt', f => { f.prJobs[0].run_attempt = 2; }, 'source-job-not-executed'],
        ['a source run re-run while it was read', f => { f.prRunsLater = [{ ...f.prRun, run_attempt: 2, status: 'in_progress' }]; }, 'source-run-superseded'],
        ['a run started after the merge', f => { f.prRuns.push({ ...f.prRun, id: 9, created_at: '2026-12-31T15:10:00Z', run_started_at: '2026-12-31T15:10:00Z', updated_at: '2026-12-31T15:30:00Z' }); }, 'source-run-after-merge'],
        ['a run re-run after the merge', f => { Object.assign(f.prRun, { run_started_at: '2026-12-31T15:10:00Z', updated_at: '2026-12-31T15:30:00Z' }); }, 'source-run-after-merge'],
        ['a required job that ended after the merge', f => { f.prRun.updated_at = '2026-12-31T15:30:00Z'; f.prJobs.at(-1).completed_at = '2026-12-31T15:20:00Z'; }, 'source-job-after-merge'],
        ['a merge without a time', f => { f.pulls[0].merged_at = 'later'; }, 'merged-pr-unproven'],
        ['an expired receipt', f => { f.artifacts[0].expired = true; }, 'source-receipt-missing-or-expired'],
        ['a missing receipt', f => { f.artifacts = []; }, 'source-receipt-missing-or-expired'],
        ['a receipt without a digest', f => { delete f.artifacts[0].digest; }, 'source-receipt-missing-or-expired'],
        ['a receipt from another run', f => { f.origin.originatingCi.runId = '9'; }, 'source-receipt-identity-mismatch'],
        ['a receipt from an older main', f => { f.origin.comparisonBase = OTHER; }, 'source-receipt-identity-mismatch'],
        ['an unreadable GitHub answer', f => { f.read = async () => { throw new Error('private'); }; }, 'merged-evidence-unavailable'],
    ])('%s runs in full', async (_, change, reason) => {
        const f = github(); change(f);
        expect(await f.verify()).toEqual({ eligible: false, reason });
    });

    // One or more real files of every class. A new pattern in the classifier without a file here fails the count below.
    const CONTROLS = [CI, '.github/workflows/nightly-node.yml', '.github/actions/setup/action.yml', 'scripts/write-software-quality-evidence.mjs',
        'scripts/write-native-execution-handoff.mjs', 'scripts/run-test-efficacy.mjs', 'scripts/lib/testExecutionEvidence.mjs',
        'scripts/lib/nativeEvidenceHandoff.mjs', 'scripts/lib/nativeTestExecutionEvidence.mjs', 'scripts/lib/sca-gate.mjs', 'scripts/ci-unit-durations.json',
        'tools/cloud-test/tests/test_nightly_suite.py', 'tools/cloud-test/nightly/nightly-plan.cjs', 'package.json', 'frontend/package.json', 'pnpm-lock.yaml',
        'pnpm-workspace.yaml', '.npmrc', '.nvmrc', 'tools/requirements.txt', 'deno.lock', 'backend/supabase/functions/deno.json',
        'backend/supabase/functions/stripe-checkout/deno.json', 'backend/supabase/functions/deno.lock', 'backend/supabase/functions/import_map.json',
        'frontend/vite.config.mjs', 'frontend/vitest.config.mjs', 'vitest.billing-journey.config.ts', 'tests/http/vitest.http.config.mjs', 'playwright.config.ts',
        'tsconfig.live.json', 'eslint.config.js', 'frontend/tests/setup.ts', 'backend/supabase/migrations/20261231140000_x.sql', 'backend/supabase/config.toml', 'vercel.json'];
    it.each(CONTROLS)('a pull request that touches %s runs in full, also when it only moved the file', async path => {
        for (const file of [{ filename: path }, { filename: 'moved', previous_filename: path }]) {
            const f = github(); f.compare.files.push(file);
            expect(await f.verify()).toEqual({ eligible: false, reason: 'evidence-inputs-changed' });
        }
    });
    it.each(['frontend/src/App.tsx', 'backend/supabase/functions/get-ai-suggestions/index.ts', 'tests/unit/a.test.js', 'product_release/QUALITY.md'])('%s alone may be carried', async path => {
        const f = github(); f.compare.files = [{ filename: path }];
        expect((await f.verify()).eligible).toBe(true);
    });

    it('every script, tool and manifest the checks really use forces a full run when it changes', () => {
        const all = spawnSync('git', ['ls-files'], { encoding: 'utf8' }).stdout.trim().split('\n'), known = new Set(all);
        const text = readFileSync(CI, 'utf8'), scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts, seen = new Set();
        const named = source => [...source.matchAll(/(?:\.\/)?((?:scripts|tools)\/[\w./-]+\.(?:mjs|cjs|js|sh|py|json))/g)].map(m => m[1]);
        const visit = file => {
            if (seen.has(file) || !known.has(file)) return; seen.add(file);
            const source = readFileSync(file, 'utf8');
            for (const [, path] of source.matchAll(/(?:from|import\(|require\(|import)\s*['"](\.[^'"]+)['"]/g)) visit(new URL(path, `file:///${file}`).pathname.slice(1));
            named(source).forEach(visit);
        };
        named(text).forEach(visit);
        for (const [, name] of text.matchAll(/pnpm (?:run )?([\w:-]+)/g)) named(scripts[name] ?? '').forEach(visit);
        const manifests = all.filter(file => /(^|\/)(package\.json|pnpm-[\w-]+\.yaml|deno\.jsonc?|deno\.lock|import_map\.json|\.npmrc|\.nvmrc|requirements[^/]*\.txt)$/.test(file));
        expect([...seen, ...manifests].filter(file => !file.startsWith('tests/') && !FULL_RUN_PATTERNS.some(path => path.test(file)))).toEqual([]);
        for (const file of ['scripts/lib/ciMergedEvidence.mjs', 'scripts/write-software-quality-evidence.mjs', 'scripts/lib/nativeEvidenceHandoff.mjs', 'scripts/production-release-policy.mjs']) expect([...seen]).toContain(file);
        expect(manifests.length).toBeGreaterThan(10);
    });
});

describe('the receipt counts only for the first attempt that wrote it', () => {
    const receipt = { ...PROOF, runId: '90', runAttempt: '1' };
    const env = { GITHUB_REPOSITORY: REPO, GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: '90',
        GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: MERGED, PR_BEFORE_SHA: BEFORE };
    it('accepts it there and nowhere else', async () => {
        expect(acceptMergedAudit(receipt, env)).toBe(true);
        expect(await acceptEngineeringAudit(receipt, env)).toBe(true);
        for (const other of [{ GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_RUN_ID: '91' }, { GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_SHA: OTHER },
            { PR_BEFORE_SHA: OTHER }, { GITHUB_REF: 'refs/heads/other' }]) expect(await acceptEngineeringAudit(receipt, { ...env, ...other })).toBe(false);
        for (const other of [{ eligible: false }, { source: { ...PROOF.source, tree: OTHER } }, { source: { ...PROOF.source, runId: 90 } }, { runAttempt: '2' }]) {
            expect(await acceptEngineeringAudit({ ...receipt, ...other }, env)).toBe(false);
        }
    });

    it('a full second attempt never meets the first attempt\'s carried receipt: it is refused by attempt, and no job reads its artifact', async () => {
        expect(await acceptEngineeringAudit(receipt, { ...env, GITHUB_RUN_ATTEMPT: '2' })).toBe(false);
        expect(await acceptEngineeringAudit({ ...receipt, runAttempt: '2' }, { ...env, GITHUB_RUN_ATTEMPT: '2' })).toBe(false);
        const uses = readdirSync('.github/workflows').flatMap(name => Object.values(load(readFileSync(`.github/workflows/${name}`, 'utf8')).jobs ?? {}))
            .flatMap(job => job.steps ?? []).filter(step => JSON.stringify(step).includes('verified-base-only-evidence'));
        expect(uses.map(step => step.uses?.split('@')[0])).toEqual(['actions/upload-artifact']);
        // Release qualification lists the jobs of the newest attempt only.
        const f = github(); f.mainRun.run_attempt = 2;
        await qualifyExactMain(MERGED, f.read);
        expect(f.reads.filter(path => path.includes('/runs/90/attempts/')).every(path => path.includes('/attempts/2/'))).toBe(true);
    });

    const ci = load(readFileSync(CI, 'utf8'));
    const bash = (script, extra) => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...process.env, ...env, FULL_REQUIRED: 'true',
        GITHUB_STEP_SUMMARY: '', BASE_ONLY_PROOF: JSON.stringify(receipt), ...extra } }).status;
    it('report needs this commit\'s own build and the live checks beside it', () => {
        const script = ci.jobs.report.steps.find(step => step.name === 'Enforce Selected Lane').run;
        const fine = { SCOPE_RESULT: 'success', BUILD_RESULT: 'success', SCA_RESULT: 'success', DOMAIN_SCAN_RESULT: 'success', DOMAIN_HOSTED_RESULT: 'success',
            CORE_CI_REQUIRED: 'true', DOMAIN_SCAN_REQUIRED: 'true', DOMAIN_HOSTED_REQUIRED: 'true' };
        expect(bash(script, fine)).toBe(0);
        for (const bad of ['SCOPE_RESULT', 'BUILD_RESULT', 'SCA_RESULT', 'DOMAIN_SCAN_RESULT', 'DOMAIN_HOSTED_RESULT']) expect(bash(script, { ...fine, [bad]: 'skipped' })).not.toBe(0);
        expect(bash(script, { ...fine, GITHUB_RUN_ATTEMPT: '2' })).not.toBe(0);
    });
    it('merge qualification needs the build, the scans and a fresh review, and refuses a failed-jobs re-run', () => {
        const script = ci.jobs['merge-qualification'].steps.find(step => step.name === 'Evaluate merge qualification (fail closed)').run;
        const results = { scope: 'success', build: 'success', 'sca-osv': 'success', 'domain-zero-reference': 'success', 'review-qualification': 'success', 'full-evidence': 'skipped' };
        const run = (change, extra) => bash(script, { EVENT_NAME: 'push', RESULTS: JSON.stringify(Object.fromEntries(Object.entries({ ...results, ...change })
            .map(([name, result]) => [name, { result }]))), ...extra });
        expect(run({})).toBe(0);
        for (const name of ['scope', 'build', 'sca-osv', 'domain-zero-reference', 'review-qualification']) expect(run({ [name]: 'failure' })).not.toBe(0);
        expect(run({}, { GITHUB_RUN_ATTEMPT: '2' })).not.toBe(0);
    });

    const runs = (job, { proof, event }) => runInNewContext(String(ci.jobs[job].if).replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/needs\.([\w-]+)\./g, 'needs["$1"].'), {
        always: () => true, success: () => true, cancelled: () => false, github: { event_name: event, ref: 'refs/heads/main', base_ref: 'main' },
        needs: new Proxy({}, { get: () => ({ result: 'success', outputs: { full_required: 'true', base_only_proof: proof } }) }) });
    it('a carried main still builds; the test jobs are left out only with a receipt', () => {
        for (const job of ['unit-shard', 'e2e', 'edge-tests', 'quality', 'unit-coverage-merge', 'health-check', 'full-evidence']) {
            expect([job, runs(job, { proof: '{}', event: 'push' }), runs(job, { proof: '', event: 'push' })]).toEqual([job, false, true]);
        }
        expect(runs('build', { proof: '{}', event: 'push' })).toBe(true);
        expect(runs('build', { proof: '{}', event: 'pull_request' })).toBe(false);
        for (const job of ['sca-osv', 'domain-hosted-config', 'review-qualification', 'merge-qualification']) expect(runs(job, { proof: '{}', event: 'push' })).toBe(true);
        const steps = ci.jobs.build.steps.map(step => step.run);
        expect(steps.indexOf('node scripts/ci-verify-build-release.mjs frontend/dist')).toBe(steps.indexOf('node scripts/ci-smart-build.mjs') + 1);
    });
    it('scope, report and merge qualification each record the accepted source, after accepting it and only then', () => {
        const names = { scope: 'steps.merged.outputs.carried', report: 'needs.scope.outputs.carried', 'merge-qualification': 'needs.scope.outputs.carried' };
        for (const [job, value] of Object.entries(names)) {
            const steps = ci.jobs[job].steps, at = steps.findIndex(step => step.name?.startsWith('Carried evidence'));
            expect(steps[at]).toEqual({ name: `Carried evidence: \${{ ${value} }}`, if: `${value} != ''`, run: 'echo "Recorded in this job\'s step name."' });
            expect(at).toBeGreaterThan(steps.findIndex(step => step.id === 'merged' || step.name === 'Enforce Selected Lane' || step.name === 'Evaluate merge qualification (fail closed)'));
        }
        expect(ci.jobs.scope.outputs.carried).toBe('${{ steps.merged.outputs.carried }}');
        expect(ci.jobs.scope.steps.find(step => step.id === 'merged').run).toContain('ncarried=${carriedWitness({runId, attempt, headSha, testedSha}, env.GITHUB_SHA)}');
    });
    it('the jobs a carried main leaves out are exactly the ones the workflow leaves out', () => {
        const left = Object.entries(ci.jobs).filter(([id]) => id !== 'build' && String(ci.jobs[id].if).includes("base_only_proof == ''")).map(([id, job]) => job.name ?? id);
        expect(left.sort()).toEqual([...CARRIED_SKIPPED_JOBS].sort());
        expect([...left, ...FRESH].sort()).toEqual(Object.entries(ci.jobs).map(([id, job]) => job.name ?? id).sort());
    });
    it('every run records the commit it checked out, first, and stops on any other', () => {
        const [checkout, tested] = ci.jobs.scope.steps;
        expect(checkout.uses).toMatch(/^actions\/checkout@/);
        expect(tested).toEqual({ name: 'Tested commit ${{ github.sha }}', run: 'test "$(git rev-parse HEAD)" = "$GITHUB_SHA"' });
        const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
        expect(bash(tested.run, { GITHUB_SHA: head })).toBe(0);
        expect(bash(tested.run, { GITHUB_SHA: OTHER })).not.toBe(0);
    });
    it('the receipt is tried only on an unforced first attempt on main', () => {
        const step = ci.jobs.scope.steps.find(s => s.id === 'merged');
        const allowed = github => runInNewContext(step.if, { github: { event_name: 'push', ref: 'refs/heads/main', event: { forced: false }, run_attempt: 1, ...github } });
        expect(allowed({})).toBe(true);
        for (const other of [{ run_attempt: 2 }, { event: { forced: true } }, { event_name: 'workflow_dispatch' }, { ref: 'refs/heads/x' }]) expect(allowed(other)).toBe(false);
        expect(step.run).toContain('readArtifact:({artifactId,digest})=>downloadPriorCiOrigin({artifactId,digest,token:env.READ_TOKEN})');
    });
});

describe('release qualification, records and history squash keep carried apart from executed', () => {
    const ranEverything = f => {
        f.mainRun.run_attempt = 2;
        f.mainJobs = REQUIRED_RELEASE_JOBS.map(name => ({ name, status: 'completed', conclusion: 'success' }));
    };
    it('qualifies a carried main by reading the source run again, without any artifact', async () => {
        const f = github();
        expect(await qualifyExactMain(MERGED, f.read)).toEqual({ allowed: true, state: 'QUALIFIED', releaseSha: MERGED, ciRunId: 90, ciAttempt: 1, carriedFrom });
        expect(f.reads.some(path => path.includes('artifacts'))).toBe(false);
    });
    it.each([
        ['a second attempt that still has skipped jobs', f => { f.mainRun.run_attempt = 2; }],
        ...FRESH.map(name => [`no fresh ${name}`, f => { f.mainJobs = f.mainJobs.map(j => j.name === name ? { ...j, conclusion: 'skipped' } : j); }]),
        ['a failed carried job', f => { f.mainJobs.push({ name: 'e2e-shard-1', status: 'completed', conclusion: 'failure' }); }],
        ['a partly run matrix', f => { f.mainJobs.push({ name: 'unit-shard-1', status: 'completed', conclusion: 'success' }); }],
        ['a carried job GitHub does not list', f => { f.mainJobs = f.mainJobs.filter(j => j.name !== 'full-evidence'); }],
        ['a skipped matrix GitHub does not list', f => { f.mainJobs = f.mainJobs.filter(j => !j.name.startsWith('e2e-shard')); }],
        ['a skipped job listed twice', f => { f.mainJobs.push(f.mainJobs.find(j => j.name === 'edge-tests')); }],
        ['a skipped matrix under other names', f => { f.mainJobs.find(j => j.name.startsWith('unit-shard')).name = 'unit-shard-1'; }],
        ['a skipped job nobody expected', f => { f.mainJobs.push({ name: 'new-check', status: 'completed', conclusion: 'skipped' }); }],
        ['a cancelled carried job', f => { f.mainJobs.find(j => j.name === 'quality').conclusion = 'cancelled'; }],
        ...WITNESSES.flatMap(name => [
            [`no witness in ${name}`, f => { f.mainJobs.find(j => j.name === name).steps = []; }],
            [`a skipped witness in ${name}`, f => { f.mainJobs.find(j => j.name === name).steps[0].conclusion = 'skipped'; }],
            [`an unfilled witness in ${name}`, f => { f.mainJobs.find(j => j.name === name).steps[0].name = 'Carried evidence: ${{ needs.scope.outputs.carried }}'; }],
            [`two witnesses in ${name}`, f => { f.mainJobs.find(j => j.name === name).steps.push(witnessStep()); }],
            ...[{ runId: 7 }, { attempt: 2 }, { headSha: OTHER }, { testedSha: OTHER }].map(other => [`a witness in ${name} of another ${Object.keys(other)[0]}`,
                f => { f.mainJobs.find(j => j.name === name).steps[0].name = `Carried evidence: ${carriedWitness({ ...carriedFrom, ...other }, MERGED)}`; }]),
            [`a witness in ${name} for another main commit`, f => { f.mainJobs.find(j => j.name === name).steps[0].name = `Carried evidence: ${carriedWitness(carriedFrom, OTHER)}`; }],
        ]),
        ['a green source run started after the merge', f => { f.prRuns.push({ ...f.prRun, id: 9, created_at: '2026-12-31T15:10:00Z' }); }],
        ['a source run re-run green after the merge', f => { Object.assign(f.prRun, { run_started_at: '2026-12-31T15:10:00Z', updated_at: '2026-12-31T15:30:00Z' }); }],
        ['a source run that failed later', f => { f.prRuns.push({ ...f.prRun, id: 9, conclusion: 'failure' }); }],
        ['content that differs', f => { f.commits[HEAD].tree.sha = OTHER; }],
        ['a tested integration tree that differs although the head matches', f => { f.commits[TESTED].tree.sha = OTHER; }],
        ['a source run without an executed review', f => { f.prJobs = f.prJobs.map(j => j.name === 'exact-head-review-qualification' ? { ...j, conclusion: 'skipped' } : j); }],
        ['a source run GitHub no longer lists', f => { f.prRuns = []; }],
        ['two merged pull requests', f => { f.pulls.push({ ...f.pulls[0], number: 78 }); }],
    ])('holds %s', async (_, change) => {
        const f = github(); change(f);
        expect(await qualifyExactMain(MERGED, f.read)).toEqual({ allowed: false, state: 'HOLD' });
    });
    const releaseCommand = (stub, extra = {}) => {
        const dir = mkdtempSync(join(tmpdir(), 'carried-release-'));
        try {
            const preload = join(dir, 'github.mjs');
            writeFileSync(preload, stub);
            return spawnSync(process.execPath, ['--import', preload, 'scripts/production-release-policy.mjs', 'authorize'], { encoding: 'utf8', timeout: 20_000,
                env: { DEPLOY_PRODUCTION: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: REPO,
                    EXPECTED_HEAD_SHA: MERGED, GITHUB_SHA: MERGED, GITHUB_RUN_ID: '91', GITHUB_RUN_ATTEMPT: '1', GH_TOKEN: 'x', ...extra } });
        } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    // The release workflow starts this script as its own process. Called as a function it cannot show a hang on its own imports.
    it.each([
        ['qualifies a carried main', () => {}, 0, { allowed: true, state: 'QUALIFIED', releaseSha: MERGED, ciRunId: 90, ciAttempt: 1, carriedFrom }],
        ['holds a carried main whose witness is missing', f => { f.mainJobs.find(j => j.name === 'report').steps = []; }, 1, { allowed: false, state: 'HOLD' }],
        ['qualifies a main that ran every test itself', ranEverything, 0, { allowed: true, state: 'QUALIFIED', releaseSha: MERGED, ciRunId: 90, ciAttempt: 2 }],
        ['holds a main whose own test failed', f => { ranEverything(f); f.mainJobs.find(j => j.name === 'e2e-shard-4').conclusion = 'failure'; }, 1, { allowed: false, state: 'HOLD' }],
    ])('the release command itself %s', async (_, change, status, answer) => {
        const f = github(); change(f);
        const answers = { [`/repos/${REPO}/deployments?environment=production-frontend&per_page=100&page=1`]: [{ id: PROVEN_THROUGH }] };
        await qualifyExactMain(MERGED, async path => (answers[path] = await f.read(path)));
        const result = releaseCommand(`const answers = ${JSON.stringify(answers)};
globalThis.fetch = async url => { const body = answers[String(url).replace('https://api.github.com', '')];
  return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 }); };`);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual(answer);
        expect(result.status).toBe(status);
    });
    it('the release command never ends as a pass when a read never answers', () => {
        const result = releaseCommand('globalThis.fetch = () => new Promise(() => {});');
        expect(result).toMatchObject({ signal: null, stdout: '' });
        expect(result.status).toBe(1);
    });
    it('the release command refuses, and names no cause, when it cannot write its decision', () => {
        const result = releaseCommand('globalThis.fetch = async () => { throw new Error("private-value"); };', { GITHUB_OUTPUT: '/private-value/missing/output' });
        expect(result).toMatchObject({ status: 1, stdout: '', stderr: 'The release check could not finish.\n' });
    });
    it('a full second attempt qualifies as executed, although the first attempt carried', async () => {
        const f = github(); f.mainRun.run_attempt = 2;
        f.mainJobs = REQUIRED_RELEASE_JOBS.map(name => ({ name, status: 'completed', conclusion: 'success' }));
        expect(await qualifyExactMain(MERGED, f.read)).toEqual({ allowed: true, state: 'QUALIFIED', releaseSha: MERGED, ciRunId: 90, ciAttempt: 2 });
        f.mainJobs[0].conclusion = 'failure';
        expect((await qualifyExactMain(MERGED, f.read)).allowed).toBe(false);
    });

    const recorded = async f => {
        const { state, record } = await generateReleaseRecord({ operation: 'frontend', phase: 'candidate',
            trigger: { eventName: 'workflow_run', ref: 'refs/heads/main', repository: REPO, expectedSha: MERGED } }, { readGithub: f.read });
        return { state, record: { ...record, recordRun: { workflow: 'release-record.yml', runId: 95, attempt: 1 }, controls: { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' } } };
    };
    it('the saved record says carried and names the run; it never writes success for a job main did not run', async () => {
        const file = await recorded(github());
        expect(file.state).toBe('CANDIDATE');
        expect(file.record.ci).toEqual({ workflow: 'ci.yml', event: 'push', branch: 'main', runId: 90, attempt: 1, carriedFrom });
        expect(file.record.requiredJobs.filter(job => job.conclusion === 'carried').map(job => job.name)).toEqual(CARRIED_RELEASE_JOBS);
        expect(validateReleaseRecordFile(JSON.stringify(file)).errors).toEqual([]);
        expect(markdownReleaseRecord(file.record)).toContain('3/19 success, 16 carried');
        expect(markdownReleaseRecord(file.record)).toContain('executed by pull request run 8, attempt 1');
    });
    it.each([
        ['carried without a source run', r => { delete r.ci.carriedFrom; }],
        ['success claimed for a carried job', r => { r.requiredJobs.find(job => job.name === 'full-evidence').conclusion = 'success'; }],
        ['a fresh job marked carried', r => { r.requiredJobs.find(job => job.name === 'build').conclusion = 'carried'; }],
        ['a source that is main\'s own run', r => { r.ci.carriedFrom.runId = 90; }],
        ['a source without a head', r => { delete r.ci.carriedFrom.headSha; }],
        ['a source without its tested commit', r => { delete r.ci.carriedFrom.testedSha; }],
        ['a carried later attempt', r => { r.ci.attempt = 2; }],
        ['an empty source', r => { r.ci.carriedFrom = null; }],
    ])('a record with %s is refused', async (_, change) => {
        const file = await recorded(github()); change(file.record);
        expect(validateReleaseRecordFile(JSON.stringify(file)).ok).toBe(false);
    });

    // The real history-squash check, unchanged: it needs a main run that executed everything itself.
    const squash = async (attempt, conclusion, jobs) => {
        const repoId = 1030860260, ownerId = 36959427, after = id(7), base = id(8), tag = 'v1.0.0-rc.2', at = m => `2026-12-31T16:${m}:00Z`;
        const run = { id: 90, run_attempt: attempt, head_sha: MERGED, head_branch: 'main', event: 'push', status: 'completed', conclusion,
            path: CI, repository: { id: repoId }, head_repository: { id: repoId }, created_at: at('00'), run_started_at: at('01'), updated_at: at('10') };
        const event = { repository: { id: repoId, full_name: REPO, pushed_at: Date.parse(at('16')) / 1000 }, ref: 'refs/heads/main', forced: true, created: false,
            deleted: false, before: MERGED, after, sender: { type: 'User', id: ownerId } };
        const comment = { id: 'IC', body: `APPROVE UNCHANGED-TREE MAIN SQUASH old=${MERGED} new=${after} baseline=refs/tags/${tag}@${base}`, createdAt: at('15'),
            lastEditedAt: null, authorAssociation: 'OWNER', author: { __typename: 'User', databaseId: ownerId } };
        const answers = { '/git/ref/heads/main': { ref: 'refs/heads/main', object: { type: 'commit', sha: after } },
            [`/git/ref/tags/${tag}`]: { ref: `refs/tags/${tag}`, object: { type: 'commit', sha: base } },
            [`/git/commits/${MERGED}`]: { sha: MERGED, tree: { sha: TREE } }, [`/git/commits/${after}`]: { sha: after, tree: { sha: TREE }, parents: [{ sha: base }] },
            '/activity': [{ id: 1, before: MERGED, after, ref: 'refs/heads/main', timestamp: at('16'), activity_type: 'force_push', actor: { type: 'User', id: ownerId } }],
            '/actions/workflows/ci.yml/runs': { total_count: 1, workflow_runs: [run] }, [`/actions/runs/90/attempts/${attempt}`]: run,
            [`/actions/runs/90/attempts/${attempt}/jobs`]: { total_count: jobs.length, jobs: jobs.map((job, i) => ({ ...job, id: i + 1, run_id: 90, run_attempt: attempt,
                head_sha: MERGED, started_at: at('02'), completed_at: at('09'), steps: [{ name: 'Read independent review from GitHub and qualify the exact head',
                    status: 'completed', conclusion: 'success', started_at: at('02'), completed_at: at('03') }] })) } };
        return acquireManualSquashTrust({ eventName: 'push', event, token: 't', fetchImpl: async url => {
            const path = new URL(url).pathname;
            return Response.json(path === '/graphql' ? { data: { repository: { nameWithOwner: REPO, databaseId: repoId, pullRequest: { number: 1905,
                comments: { totalCount: 1, nodes: [comment], pageInfo: { hasNextPage: false, endCursor: null } } } } } } : answers[path.replace(`/repos/${REPO}`, '')]);
        } });
    };
    it('a carried main cannot start a history squash; re-running all its jobs can; a newer failed attempt cannot', async () => {
        const full = REQUIRED_RELEASE_JOBS.map(name => ({ name, status: 'completed', conclusion: 'success' }));
        expect(await squash(1, 'success', github().mainJobs)).toEqual({ ok: false, reason: 'prior-jobs-unproven' });
        expect(await squash(2, 'success', full)).toMatchObject({ ok: true, priorCiRunId: 90, priorCiAttempt: 2 });
        expect(await squash(3, 'failure', full)).toEqual({ ok: false, reason: 'prior-ci-unproven' });
    });

    it('a proof that needs metrics made on this commit stops with the way forward when main carried them', () => {
        const step = load(readFileSync('.github/workflows/specialized-release-proofs.yml', 'utf8'));
        const run = Object.values(step.jobs).flatMap(job => job.steps ?? []).find(s => s.name === 'Fetch software quality evidence from CI').run;
        const script = run.slice(run.indexOf('CI_RUN_ID=""'));
        const go = count => spawnSync('bash', ['-c', `set -euo pipefail
gh() { case "$1 $2" in "run list") echo 90;; "run download") echo DOWNLOADED;; *) case "$2" in *artifacts*) echo ${count};; *) echo '{}';; esac;; esac; }
${script}`], { encoding: 'utf8', env: { ...process.env, GITHUB_SHA: MERGED, GITHUB_REPOSITORY: REPO, RUNNER_TEMP: process.env.TMPDIR ?? '/tmp', GITHUB_ENV: '/dev/null' } });
        expect(go(1).stdout).toContain('DOWNLOADED');
        const carried = go(0);
        expect(carried.status).toBe(1);
        expect(carried.stdout).toContain('Re-run all jobs');
        expect(carried.stdout).not.toContain('DOWNLOADED');
    });
});
