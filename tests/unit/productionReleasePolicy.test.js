// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { load } from 'js-yaml';
import { authorizeProductionRelease, discoverServedRelease, releaseIntent, verifyServedRelease, REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const intent = { deployProduction: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main',
    repository: 'relativityE/speaksharp', expectedSha: SHA, resolvedSha: SHA };
const requiredJobs = ['build', 'edge-tests', 'unit-coverage-merge', 'health-check', 'full-evidence',
    'exact-head-review-qualification', 'merge-qualification',
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((shard) => `unit-shard-${shard}`),
    ...[1, 2, 3, 4].map((shard) => `e2e-shard-${shard}`)];
function fixture({ main = SHA, finalMain = main, conclusion = 'success', status = 'completed',
    jobs = requiredJobs.map((name) => ({ name, status: 'completed', conclusion: 'success' })), runs } = {}) {
    let mainReads = 0;
    return vi.fn(async (path) => {
        if (path.endsWith('/git/ref/heads/main')) return { object: { sha: mainReads++ ? finalMain : main } };
        if (path.includes('/workflows/ci.yml/runs?')) return { workflow_runs: runs ?? [
            { id: 123, run_attempt: 2, head_sha: SHA, head_branch: 'main', event: 'push', status, conclusion },
        ] };
        if (path.endsWith('/runs/123/attempts/2/jobs?per_page=100&page=1')) return { jobs };
        throw new Error('unexpected read');
    });
}

describe('actual production gate: default off and exact completed qualification', () => {
    it.each([undefined, '', false, 'false'])('missing/false %j does not even invoke the GitHub reader', async (deployProduction) => {
        const reader = vi.fn();
        expect(await authorizeProductionRelease({ ...intent, deployProduction }, reader)).toEqual({ allowed: false, state: 'OFF' });
        expect(reader).not.toHaveBeenCalled();
    });
    it.each(['TRUE', '1', 1, null, {}, [], ' true '])('malformed flag %j is never permission', async (deployProduction) => {
        const reader = vi.fn();
        expect(await authorizeProductionRelease({ ...intent, deployProduction }, reader)).toEqual({ allowed: false, state: 'HOLD' });
        expect(reader).not.toHaveBeenCalled();
    });
    it.each([
        { eventName: 'push' }, { eventName: 'pull_request' }, { eventName: 'schedule' },
        { ref: 'refs/heads/feature' }, { ref: 'refs/tags/main' }, { repository: 'foreign/repo' },
        { expectedSha: 'main' }, { expectedSha: 'A'.repeat(40) }, { resolvedSha: OTHER },
    ])('rejects untrusted event/ref/source before reads: %j', async (override) => {
        const reader = vi.fn();
        expect((await authorizeProductionRelease({ ...intent, ...override }, reader)).allowed).toBe(false);
        expect(reader).not.toHaveBeenCalled();
    });
    it('qualifies only the exact current main and latest complete CI attempt', async () => {
        const reader = fixture();
        expect(await authorizeProductionRelease(intent, reader)).toEqual({ allowed: true, state: 'QUALIFIED', releaseSha: SHA, ciRunId: 123, ciAttempt: 2 });
        expect(reader.mock.calls[1][0]).toContain(`event=push&head_sha=${SHA}`);
        expect(reader.mock.calls[2][0]).toContain('/attempts/2/jobs');
    });
    it.each(['failure', 'cancelled', 'skipped', null])('non-success CI %s cannot authorize', async (conclusion) => {
        expect((await authorizeProductionRelease(intent, fixture({ conclusion }))).allowed).toBe(false);
    });
    it.each(['in_progress', 'queued', 'waiting'])('pending CI %s cannot authorize', async (status) => {
        expect((await authorizeProductionRelease(intent, fixture({ status }))).allowed).toBe(false);
    });
    it('does not reuse old success when a newer run failed', async () => {
        const good = { id: 123, run_attempt: 2, head_sha: SHA, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' };
        expect((await authorizeProductionRelease(intent, fixture({ runs: [good, { ...good, id: 124, conclusion: 'failure' }] }))).allowed).toBe(false);
    });
    it.each(requiredJobs)('missing required full-lane job %s is HOLD', async (missing) => {
        const jobs = requiredJobs.filter((name) => name !== missing).map((name) => ({ name, status: 'completed', conclusion: 'success' }));
        expect((await authorizeProductionRelease(intent, fixture({ jobs }))).allowed).toBe(false);
    });
    it('main advancing during reads prevents qualification', async () => {
        expect((await authorizeProductionRelease(intent, fixture({ finalMain: OTHER }))).allowed).toBe(false);
    });
    it('read failure stays bounded without leaking response/error content', async () => {
        expect(await authorizeProductionRelease(intent, async () => { throw new Error('private-value'); }))
            .toEqual({ allowed: false, state: 'HOLD' });
    });
    it.each(['failure', 'skipped', null])('even one non-success shard %s prevents release', async (conclusion) => {
        const jobs = requiredJobs.map((name) => ({ name, status: 'completed', conclusion: name === 'e2e-shard-4' ? conclusion : 'success' }));
        expect((await authorizeProductionRelease(intent, fixture({ jobs }))).allowed).toBe(false);
    });
    it('actual CLI missing flag is OFF without credentials/network', () => {
        const result = spawnSync(process.execPath, ['scripts/production-release-policy.mjs', 'authorize'], { env: {}, encoding: 'utf8', timeout: 5000 });
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ allowed: false, state: 'OFF' });
        expect(result.stderr).toBe('');
    });
});

// Execute the expressions actually assigned to credential-bearing jobs. Even if an upstream output
// were forged as allowed, the direct false/missing input must prevent environment/secret admission.
function condition(expression, flag, allowed = 'true', operation = 'all') {
    const needs = new Proxy({}, { get: () => ({ result: 'success', outputs: { allowed, deploy_edge_functions: 'true' } }) });
    const script = String(expression).replace(/^\$\{\{\s*|\s*\}\}$/g, '')
        .replace(/needs\.([\w-]+)\./g, 'needs["$1"].');
    return runInNewContext(script, { inputs: { deploy_production: flag, operation }, needs,
        github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main' }, always: () => true }, { timeout: 100 });
}
const workflow = (name) => load(readFileSync(`.github/workflows/${name}.yml`, 'utf8'));
describe('production workflow admission before production environments and secrets', () => {
    it('release qualification includes every actual CI unit and browser matrix member', () => {
        const ci = workflow('ci');
        for (const [id, prefix] of [['unit-shard', 'unit-shard'], ['e2e', 'e2e-shard']]) {
            for (const shard of ci.jobs[id].strategy.matrix.shard) {
                expect(REQUIRED_RELEASE_JOBS).toContain(`${prefix}-${shard}`);
            }
        }
    });
    for (const [name, jobs, gate] of [
        ['deploy-supabase-migrations', ['invalidate-account-closure-authority', 'deploy-edge-functions', 'verify-edge-functions', 'deploy-production-db'], 'validate-edge-configuration'],
        ['apply-exact-allowlisted-migration', ['apply-one-allowlisted-migration'], 'production-policy'],
        ['apply-webhook-db-prerequisite', ['apply-exact-webhook-prerequisite'], 'production-policy'],
        ['production-release', ['release-edge', 'release-frontend'], 'production-policy'],
    ]) {
        it(`${name}: default off plus actual gate helper controls production admission`, () => {
            const wf = workflow(name);
            expect(wf.on.workflow_dispatch.inputs.deploy_production).toMatchObject({ type: 'boolean', default: false });
            for (const jobName of jobs) {
                const job = wf.jobs[jobName];
                expect(condition(job.if, false)).toBe(false);
                expect(condition(job.if, undefined)).toBe(false);
                expect(condition(job.if, true, 'false')).toBe(false);
                expect(job.if).toContain(`needs.${gate}.outputs.allowed == 'true'`);
            }
            expect(wf.jobs[gate].steps.some((step) => step.run === 'node scripts/production-release-policy.mjs authorize')).toBe(true);
            expect(wf.jobs[gate].environment).toBeUndefined();
            expect(wf.jobs[gate].outputs.allowed).toBe('${{ steps.policy.outputs.allowed }}');
        });
    }
    it('main push cannot call the production backend; reusable receiver defaults off independently', () => {
        const caller = workflow('deploy-supabase-edge-release');
        expect(condition(caller.jobs['deploy-reviewed-edge-release'].if, true)).toBe(false);
        expect(caller.jobs['deploy-reviewed-edge-release'].with.deploy_production).toBe(false);
        expect(workflow('deploy-supabase-migrations').on.workflow_call.inputs.deploy_production.default).toBe(false);
    });
    it.each(['frontend', 'edge-functions'])('qualified deliberate %s route remains usable with exact confirmation', (operation) => {
        const wf = workflow('production-release');
        const selected = operation === 'frontend' ? 'release-frontend' : 'release-edge';
        const other = operation === 'frontend' ? 'release-edge' : 'release-frontend';
        expect(condition(wf.jobs[selected].if, true, 'true', operation)).toBe(true);
        expect(condition(wf.jobs[other].if, true, 'true', operation)).toBe(false);
        const script = wf.jobs['validate-release'].steps[0].run;
        const run = (confirm) => spawnSync('bash', ['-c', script], {
            env: { PATH: '/usr/bin:/bin', OPERATION: operation, EXPECTED_HEAD_SHA: SHA, CONFIRM: confirm },
            encoding: 'utf8', timeout: 3000,
        });
        expect(run(`RELEASE ${operation} AT ${SHA}`).status).toBe(0);
        expect(run(`RELEASE ${operation} AT ${OTHER}`).status).not.toBe(0);
        expect(run('').status).not.toBe(0);
    });
    it('deliberate frontend upload serializes with direct backend/migration workflows', () => {
        const release = workflow('production-release');
        expect(release.jobs['release-frontend'].concurrency).toEqual(workflow('deploy-supabase-migrations').concurrency);
        expect(release.jobs['release-frontend'].concurrency).toEqual(workflow('apply-exact-allowlisted-migration').concurrency);
    });
    it.each(['Prepare the exact production build (no upload)', 'Upload one prebuilt production release'])('%s: resolves configured Vercel variables, keeping only the token secret', (name) => {
        const step = workflow('production-release').jobs['release-frontend'].steps.find((value) => value.name === name);
        const render = (expression, vars) => runInNewContext(String(expression).replace(/^\$\{\{\s*|\s*\}\}$/g, ''),
            { vars, secrets: { VERCEL_ACCESS_TOKEN: 'synthetic-token' } }, { timeout: 100 });
        const vars = { VERCEL_PROJECT_ID: 'configured-project', VERCEL_TEAM_ID: 'configured-team', VERCEL_ORG_ID: 'configured-org' };
        expect(render(step.env.VERCEL_PROJECT_ID, vars)).toBe('configured-project');
        expect(render(step.env.VERCEL_ORG_ID, vars)).toBe('configured-team');
        expect(render(step.env.VERCEL_ORG_ID, { ...vars, VERCEL_TEAM_ID: '' })).toBe('configured-org');
        expect(render(step.env.VERCEL_ACCESS_TOKEN, vars)).toBe('synthetic-token');
    });
    it.each(['apply-exact-allowlisted-migration', 'apply-webhook-db-prerequisite'])('%s: policy reads precede the final main read, immediately followed by apply', (name) => {
        const wf = workflow(name);
        const job = Object.values(wf.jobs).find((value) => value.environment === 'production-db');
        const index = job.steps.findIndex((step) => /^Revalidate main/i.test(step.name ?? ''));
        expect(index).toBeGreaterThan(-1);
        const guard = job.steps[index];
        expect(guard.run).toContain('node scripts/production-release-policy.mjs authorize');
        expect(guard.run.indexOf('gh api')).toBeGreaterThan(guard.run.indexOf('production-release-policy.mjs authorize'));
        expect(job.steps[index + 1].name).toBe('Apply the exact reviewed migration');
        expect(guard.env.DEPLOY_PRODUCTION).toBe('${{ inputs.deploy_production }}');
    });
    it('ordinary main merges do not start live canaries; scheduled health remains bound to served SHA', () => {
        const wf = workflow('canary');
        expect(wf.on.push).toBeUndefined();
        expect(wf.on.schedule).toHaveLength(2);
        const readiness = wf.jobs['migration-readiness'];
        const served = readiness.steps.find((step) => step.id === 'served');
        const source = readiness.steps[0];
        const observer = readiness.steps.find((step) => step.id === 'readiness');
        const smoke = wf.jobs['canary-check'];
        const terminal = wf.jobs['canary-result'];
        expect(wf.jobs['release-binding']).toBeUndefined();
        expect(readiness.environment).toBe('canary-readiness');
        expect(JSON.stringify(readiness)).not.toMatch(/secrets|setup-cli|SUPABASE_DB_PASSWORD|SUPABASE_ACCESS_TOKEN/);
        expect(readiness.if).toContain("github.ref == 'refs/heads/main'");
        expect(readiness.permissions).toEqual({ contents: 'read' });
        expect(readiness.env).toBeUndefined();
        expect(source.with).toMatchObject({ ref: '${{ github.sha }}', path: '.canary-binding', 'persist-credentials': false });
        expect(served['working-directory']).toBe(source.with.path);
        expect(served.run).toBe('node scripts/production-release-policy.mjs discover');
        expect(served.env).toEqual({ GH_TOKEN: '${{ github.token }}' });
        expect(readiness.steps.indexOf(served)).toBeLessThan(readiness.steps.indexOf(observer));
        expect(observer.env.BOUND_RELEASE_SHA).toBe('${{ steps.served.outputs.release_sha }}');
        expect(observer['working-directory']).toBe(source.with.path);
        expect(readiness.outputs).toMatchObject({
            release_sha: '${{ steps.served.outputs.release_sha }}',
            binding_result: '${{ steps.served.outcome }}',
            binding_reason: '${{ steps.served.outputs.reason }}',
            observed_sha: '${{ steps.served.outputs.observed_sha }}',
        });
        const fresh = '${{ needs.migration-readiness.outputs.release_sha }}';
        expect(smoke.needs).toBe('migration-readiness');
        expect(smoke.if).toContain("needs.migration-readiness.outputs.binding_result == 'success'");
        expect(smoke.if).toContain("needs.migration-readiness.outputs.release_sha != ''");
        expect(smoke.steps.find((step) => step.name === 'Checkout code').with.ref).toBe(fresh);
        const smokeSteps = smoke.steps.filter((step) => step.env?.EXPECTED_RELEASE_SHA);
        expect(smokeSteps.map((step) => step.env.EXPECTED_RELEASE_SHA)).toEqual([fresh, fresh]);
        expect(smokeSteps.map((step) => step.run)).toEqual(['pnpm test:deploy:prod', 'pnpm test:deploy:prod']);
        expect(terminal.needs).toEqual(['migration-readiness', 'canary-check']);
        expect(terminal.steps[0].env).toMatchObject({
            BINDING_RESULT: '${{ needs.migration-readiness.outputs.binding_result }}',
            BINDING_REASON: '${{ needs.migration-readiness.outputs.binding_reason }}',
            BOUND_RELEASE_SHA: fresh,
            OBSERVED_SHA: '${{ needs.migration-readiness.outputs.observed_sha }}',
        });
        expect(JSON.stringify(wf)).not.toContain('PRODUCTION_RELEASE_SHA');
    });
    it('discovers served B at the start and still refuses C after binding', async () => {
        let live = SHA;
        const fetcher = vi.fn(async () => new Response(`window.__APP_RELEASE__="${live}";`));
        const compare = vi.fn(async () => ({ status: 'identical', behind_by: 0, base_commit: { sha: OTHER } }));
        // Release discovery starts at execution; a later release drift is still refused.
        live = OTHER;
        const fresh = await discoverServedRelease(fetcher, compare);
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(compare).toHaveBeenCalledWith(`/repos/relativityE/speaksharp/compare/${OTHER}...main`);
        expect(fresh).toMatchObject({ allowed: true, releaseSha: OTHER });
        expect((await verifyServedRelease(fresh.releaseSha, fetcher)).allowed).toBe(true);
        live = 'c'.repeat(40);
        expect((await verifyServedRelease(fresh.releaseSha, fetcher)).allowed).toBe(false);
    });
});

describe('scheduled health and release receipts cannot borrow unserved main identity', () => {
    it.each([undefined, '', 'main', 'a'.repeat(39)])('missing binding %s holds before HTTP', async (sha) => {
        const fetcher = vi.fn();
        expect((await verifyServedRelease(sha, fetcher)).allowed).toBe(false);
        expect(fetcher).not.toHaveBeenCalled();
    });
    it('matches actual canonical HTML, with redirect refusal and timeout', async () => {
        const fetcher = vi.fn(async () => new Response(`<script>window.__APP_RELEASE__="${SHA}";</script>`));
        expect(await verifyServedRelease(SHA, fetcher)).toEqual({ allowed: true, state: 'SERVED', releaseSha: SHA });
        expect(fetcher.mock.calls[0][0]).toBe('https://speaksharp-public.vercel.app/');
        expect(fetcher.mock.calls[0][1]).toMatchObject({ redirect: 'error', signal: expect.any(AbortSignal) });
    });
    it.each([OTHER, null])('stale/missing served identity %s is HOLD', async (served) => {
        expect((await verifyServedRelease(SHA, async () => new Response(`window.__APP_RELEASE__="${served}";`))).allowed).toBe(false);
    });
    it('HTTP denial is HOLD, never product PASS', async () => {
        expect((await verifyServedRelease(SHA, async () => new Response('private', { status: 403 }))).allowed).toBe(false);
    });
    it('conflicting release markers cannot qualify even if the first one matches', async () => {
        expect((await verifyServedRelease(SHA, async () => new Response(`window.__APP_RELEASE__="${SHA}";window.__APP_RELEASE__="${OTHER}";`))).allowed).toBe(false);
    });
    it('oversized HTML is cancelled and held', async () => {
        const cancel = vi.fn();
        const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(2_000_001)); }, cancel });
        expect((await verifyServedRelease(SHA, async () => new Response(body))).allowed).toBe(false);
        expect(cancel).toHaveBeenCalled();
    });
    it('a valid intent by itself never implies qualification', () => {
        expect(releaseIntent(intent)).toEqual({ allowed: true, state: 'INTENT' });
    });
});

describe('PO 2026-11-29: frontend-only releases run in their own main-only environment; nothing else can use it', () => {
    const dir = new URL('../../.github/workflows/', import.meta.url);
    const all = readdirSync(dir).filter((f) => f.endsWith('.yml')).map((f) => ({ file: f, wf: load(readFileSync(new URL(f, dir), 'utf8')) }));
    const envOf = (job) => (typeof job.environment === 'string' ? job.environment : job.environment?.name);
    const release = all.find(({ file }) => file === 'production-release.yml').wf.jobs;

    it('only release-frontend uses production-frontend; every other production mutation stays on production-db', () => {
        const users = all.flatMap(({ file, wf }) => Object.entries(wf.jobs ?? {}).filter(([, job]) => envOf(job) === 'production-frontend').map(([name]) => `${file}:${name}`));
        expect(users).toEqual(['production-release.yml:release-frontend']);
        // Direct mutation jobs keep the reviewed environment; the Edge/migration releases call reusable workflows whose own jobs
        // are on production-db (and the rule above proves no job anywhere else uses production-frontend).
        expect(envOf(release['enable-coaching-readiness'])).toBe('production-db');
        const reviewed = all.flatMap(({ wf }) => Object.values(wf.jobs ?? {})).filter((job) => envOf(job) === 'production-db').length;
        expect(reviewed).toBeGreaterThan(3);
        expect(release['release-frontend'].needs).toEqual(['production-policy', 'validate-release', 'release-docs-currency',
            'verify-frontend-release-environment']);
    });

    it('Claude path (Sam on #2018): the test-grant setup is a production-db, main-gated, fixed-term owner write with no input reaching SQL', () => {
        const job = release['claude-test-grant'];
        expect(envOf(job)).toBe('production-db');
        expect(job.needs).toEqual(['verify-coaching-readiness-release-gate']);
        expect(job.if).toContain("inputs.operation == 'claude-test-grant'");
        expect(release['verify-coaching-readiness-release-gate'].if).toContain("inputs.operation == 'claude-test-grant'");
        expect(job.concurrency.group).toBe('production-database-migrations');
        // Reviewed constants only: one stable experiment id and the approved Sonnet model; amount/runs/expiry live in the SQL.
        expect(job.env).toEqual({ CLAUDE_TEST_EXPERIMENT_ID: 'claude-mvp-proof-1207', CLAUDE_TEST_PREVIOUS_EXPERIMENT_ID: 'claude-j3b-1205',
            CLAUDE_TEST_MODEL: 'claude-sonnet-5-5' });
        const names = job.steps.map((step) => step.name).filter(Boolean);
        // Review of #2018 5ab49cf4: the read-only migration check runs FIRST, then the main recheck, then the single write.
        expect(names).toEqual(['Require the Claude provider migration (read-only)', 'Recheck exact green main before the production write',
            'Create (or return) the experiment grant and its run-scoped pin']);
        const prereq = job.steps.find((step) => step.name === 'Require the Claude provider migration (read-only)').run;
        expect(prereq).toContain('default_transaction_read_only=on');
        expect(prereq).toContain("version = '20261129230000'");
        expect(prereq).not.toContain('setup_claude_test_grant_v1');
        // No drain invalidation: two data rows, no function, migration or secret change.
        expect(JSON.stringify(job)).not.toContain('account-closure-invalidate');
        const write = job.steps.find((step) => step.name === 'Create (or return) the experiment grant and its run-scoped pin').run;
        expect(write).toContain("SELECT public.setup_claude_test_grant_v1(:'experiment', :'model');");
        // PO 2026-11-30: one transaction clears ONLY the previous experiment's pin, then creates the new grant and pin.
        expect(write).toContain(`"BEGIN;" "DELETE FROM public.coaching_model_pin WHERE experiment_id = :'previous';"`);
        expect(write).toContain(`"SELECT public.setup_claude_test_grant_v1(:'experiment', :'model');" "COMMIT;"`);
        expect(write.match(/DELETE FROM/g)).toHaveLength(1);
        expect(write).not.toMatch(/provider_spend_(grants|grant_runs|attempts)/);
        expect(write).not.toMatch(/inputs\.|github\.event/);
        // PO 2026-11-30: the validated grant id is printed in the log, only after the terms check, and only if it is a uuid.
        const logLine = write.split('\n').find((line) => line.includes('Claude test grant id:'));
        expect(write.indexOf(logLine)).toBeGreaterThan(write.indexOf('jq -e --arg model'));
        const jqProgram = logLine.match(/jq -er '([^']+)'/)[1];
        const runJq = (json) => spawnSync('jq', ['-er', jqProgram], { input: json, encoding: 'utf8' });
        const ok = runJq(JSON.stringify({ grant_id: '91d05a52-5478-41e0-bfcb-86d6b0b5a404', model: 'claude-sonnet-5-5' }));
        expect([ok.status, ok.stdout.trim()]).toEqual([0, 'Claude test grant id: 91d05a52-5478-41e0-bfcb-86d6b0b5a404']);
        // Negative controls: a missing or malformed id prints nothing and fails the step.
        for (const bad of [{}, { grant_id: null }, { grant_id: 'not-a-uuid; echo $SECRET' }, { grant_id: '91D05A52-5478-41E0-BFCB-86D6B0B5A404' }]) {
            const r = runJq(JSON.stringify(bad));
            expect({ bad, status: r.status === 0, out: r.stdout.trim() }).toEqual({ bad, status: false, out: '' });
        }
        expect(JSON.stringify(job)).not.toMatch(/\$\{\{\s*(inputs|github\.event)\.[a-z_]+\s*\}\}[^"]*setup_claude/);
        // No pin-clearing operation in this PR (Sam): expired or exhausted grants already refuse.
        expect(Object.keys(release)).not.toContain('clear-claude-pin');
    });

    it('negative control: moving an Edge or migration job onto production-frontend is caught by the same rule', () => {
        const mutated = all.map(({ file, wf }) => ({ file, wf: structuredClone(wf) }));
        mutated.find(({ file }) => file === 'production-release.yml').wf.jobs['release-edge'].environment = 'production-frontend';
        const users = mutated.flatMap(({ file, wf }) => Object.entries(wf.jobs ?? {}).filter(([, job]) => envOf(job) === 'production-frontend').map(([name]) => `${file}:${name}`));
        expect(users).not.toEqual(['production-release.yml:release-frontend']);
    });

    it('the environment check fails closed unless production-frontend allows exactly the main branch', () => {
        const script = release['verify-frontend-release-environment'].steps[0].run;
        const bin = mkdtempSync(join(tmpdir(), 'gh-double-'));
        const run = (env, policies) => {
            writeFileSync(join(bin, 'gh'), `#!/bin/bash\nif [[ "$*" == *deployment-branch-policies* ]]; then echo '${JSON.stringify(policies)}'; else echo '${JSON.stringify(env)}'; fi\n`, { mode: 0o755 });
            return spawnSync('bash', ['-c', script], { env: { PATH: `${bin}:/usr/bin:/bin`, REPOSITORY: 'relativityE/speaksharp', GH_TOKEN: 'x' }, encoding: 'utf8', timeout: 5000 }).status;
        };
        const ok = { deployment_branch_policy: { custom_branch_policies: true, protected_branches: false }, protection_rules: [{ type: 'branch_policy' }] };
        expect(run(ok, [{ branch_policies: [{ name: 'main', type: 'branch' }] }])).toBe(0);
        expect(run(ok, [{ branch_policies: [{ name: 'main', type: 'branch' }, { name: 'release/*', type: 'branch' }] }])).not.toBe(0);
        expect(run(ok, [{ branch_policies: [{ name: 'main', type: 'tag' }] }])).not.toBe(0);
        expect(run(ok, [{ branch_policies: [] }])).not.toBe(0);
        expect(run({ deployment_branch_policy: null }, [{ branch_policies: [{ name: 'main', type: 'branch' }] }])).not.toBe(0);
        // Review of #2016: a missing or null rule type is never taken as proof of a branch rule.
        expect(run(ok, [{ branch_policies: [{ name: 'main' }] }])).not.toBe(0);
        expect(run(ok, [{ branch_policies: [{ name: 'main', type: null }] }])).not.toBe(0);
    });

    it('the first credentialed step (vercel pull) can only run after the environment check, and upload is re-authorized immediately before', () => {
        const job = release['release-frontend'];
        expect(job.needs).toContain('verify-frontend-release-environment');
        const steps = job.steps;
        const firstCredentialed = steps.findIndex((step) => JSON.stringify(step.env ?? {}).includes('VERCEL_ACCESS_TOKEN'));
        expect(steps[firstCredentialed].name).toBe('Prepare the exact production build (no upload)');
        expect(steps[firstCredentialed].run).toMatch(/vercel@[\d.]+ pull/);
        const upload = steps.findIndex((step) => step.name === 'Upload one prebuilt production release');
        expect(steps[upload - 1].run).toContain('node scripts/production-release-policy.mjs authorize');
        // The check job itself holds no credential beyond the read-only GitHub token.
        expect(JSON.stringify(release['verify-frontend-release-environment'])).not.toMatch(/VERCEL|SUPABASE|secrets\./);
    });
});

// P8 (PO 2026-12-04): release-docs staleness blocks a frontend or Edge RELEASE, not a pull request. The check runs on the
// exact authorized SHA before either publish job; operations that publish no code (grant, readiness toggle, account
// closure) and every recovery path outside this workflow are never held by docs age.
describe('release-docs currency gates frontend and Edge publishing only', () => {
    const wf = workflow('production-release');
    const job = wf.jobs['release-docs-currency'];
    const GATED = ['frontend', 'edge-functions'];
    const UNGATED = ['account-closure-only', 'enable-coaching-readiness', 'claude-test-grant'];
    const closure = (name, seen = new Set()) => {
        for (const dep of [wf.jobs[name].needs ?? []].flat()) if (!seen.has(dep)) { seen.add(dep); closure(dep, seen); }
        return seen;
    };

    it('runs after the policy and confirmation, only for frontend and Edge, with no environment or credential', () => {
        expect(job.needs).toEqual(['production-policy', 'validate-release']);
        for (const operation of GATED) expect(condition(job.if, true, 'true', operation)).toBe(true);
        for (const operation of UNGATED) expect(condition(job.if, true, 'true', operation)).toBe(false);
        expect(condition(job.if, false, 'true', 'frontend')).toBe(false);
        expect(condition(job.if, true, 'false', 'frontend')).toBe(false);
        expect(job.environment).toBeUndefined();
        expect(JSON.stringify(job)).not.toMatch(/secrets\.|VERCEL|SUPABASE/);
    });

    it('measures the exact authorized SHA on full history, in release mode', () => {
        const checkout = job.steps.find((step) => String(step.uses).startsWith('actions/checkout@'));
        expect(checkout.with).toEqual({ ref: '${{ inputs.expected_head_sha }}', 'fetch-depth': 0, 'persist-credentials': false });
        const check = job.steps.find((step) => String(step.run ?? '').includes('check-docs-currency'));
        expect(check.run.trim()).toBe('node scripts/check-docs-currency.mjs --mode=release');
        expect(check.env).toEqual({ EXPECTED_HEAD_SHA: '${{ inputs.expected_head_sha }}', OPERATION: '${{ inputs.operation }}',
            DOCS_AGE_WAIVER: '${{ inputs.emergency_docs_waiver }}',
            // Read-only GitHub reads, used only to prove an owner-approved squash carried a displaced baseline.
            GITHUB_TOKEN: '${{ github.token }}' });
        expect(job.steps.indexOf(checkout)).toBeLessThan(job.steps.indexOf(check));
    });

    it('the emergency waiver is an optional, default-empty input read ONLY by the docs check (no other approval changes)', () => {
        expect(wf.on.workflow_dispatch.inputs.emergency_docs_waiver).toMatchObject({ type: 'string', required: false, default: '' });
        const text = readFileSync('.github/workflows/production-release.yml', 'utf8');
        // Read twice: by this workflow's docs check and passed to the shared Edge boundary for the same exact SHA.
        expect(text.match(/inputs\.emergency_docs_waiver/g)).toHaveLength(2);
        expect(wf.jobs['release-edge'].with.docs_age_waiver).toBe('${{ inputs.emergency_docs_waiver }}');
        for (const name of Object.keys(wf.jobs).filter((n) => n !== 'release-edge' && n !== 'release-docs-currency')) {
            expect(JSON.stringify(wf.jobs[name])).not.toMatch(/emergency_docs_waiver/);
        }
        // The confirmation contract is untouched by the waiver.
        expect(wf.jobs['validate-release'].steps[0].env).toEqual({ OPERATION: '${{ inputs.operation }}',
            EXPECTED_HEAD_SHA: '${{ inputs.expected_head_sha }}', CONFIRM: '${{ inputs.confirm }}' });
    });

    it('both publish jobs wait on it', () => {
        expect(wf.jobs['release-frontend'].needs).toContain('release-docs-currency');
        expect(wf.jobs['release-edge'].needs).toContain('release-docs-currency');
    });

    it.each(UNGATED)('control: %s never waits on docs age, directly or through another job', (operation) => {
        const selected = Object.entries(wf.jobs).filter(([, value]) => {
            try { return condition(value.if, true, 'true', operation); } catch { return false; }
        }).map(([name]) => name);
        expect(selected.length).toBeGreaterThan(0);
        for (const name of selected) {
            expect(name).not.toBe('release-docs-currency');
            expect(closure(name).has('release-docs-currency')).toBe(false);
        }
    });

    it('control: nothing outside the release workflow and the PR-mode CI step calls the check (rollback paths stay free)', () => {
        const dir = new URL('../../.github/workflows/', import.meta.url);
        const callers = readdirSync(dir).filter((f) => f.endsWith('.yml'))
            .filter((f) => readFileSync(new URL(f, dir), 'utf8').includes('check-docs-currency')).sort();
        expect(callers).toEqual(['ci.yml', 'deploy-supabase-migrations.yml', 'production-release.yml']);
        expect(readFileSync(new URL('ci.yml', dir), 'utf8')).not.toMatch(/check-docs-currency\.mjs --mode=release/);
    });
});

// Codex review of #2066 at 892ca21c: a DIRECT deploy-supabase-migrations.yml dispatch (edge-functions,
// migrations-and-edge-functions or all) publishes Edge code without production-release.yml. The release-mode docs gate
// therefore also sits at that shared Edge boundary, before any job that mutates production.
describe('release-docs currency at the shared Edge deployment boundary', () => {
    const deploy = workflow('deploy-supabase-migrations');
    const validate = deploy.jobs['validate-edge-configuration'];
    const steps = validate.steps;
    const resolve = steps.findIndex((step) => step.id === 'resolve');
    const gate = steps.findIndex((step) => String(step.run ?? '').includes('check-docs-currency'));
    const closure = (name, seen = new Set()) => {
        for (const dep of [deploy.jobs[name].needs ?? []].flat()) if (!seen.has(dep)) { seen.add(dep); closure(dep, seen); }
        return seen;
    };

    it('validate-edge-configuration runs the release-mode check on the exact SHA whenever Edge publishing is resolved on', () => {
        expect(gate).toBeGreaterThan(resolve);
        expect(resolve).toBeGreaterThan(-1);
        const step = steps[gate];
        expect(step.if).toBe("${{ steps.resolve.outputs.deploy_edge_functions == 'true' }}");
        expect(step.run.trim()).toBe('node scripts/check-docs-currency.mjs --mode=release');
        expect(step.env).toEqual({ EXPECTED_HEAD_SHA: '${{ inputs.expected_head_sha }}', OPERATION: '${{ inputs.operation }}',
            DOCS_AGE_WAIVER: '${{ inputs.docs_age_waiver }}',
            // Read-only GitHub reads, used only to prove an owner-approved squash carried a displaced baseline.
            GITHUB_TOKEN: '${{ github.token }}' });
        // The checkout it measures is the authorized SHA (authorize requires github.sha == expected_head_sha) on full history.
        const checkout = steps.find((s) => String(s.uses).startsWith('actions/checkout@'));
        expect(checkout.with).toEqual({ ref: '${{ github.sha }}', 'fetch-depth': 0, 'persist-credentials': false });
        expect(steps.findIndex((s) => s.id === 'policy')).toBeLessThan(gate);
    });

    it('every production-mutating job depends on that validation, and Edge publishing requires its success', () => {
        for (const name of Object.keys(deploy.jobs).filter((n) => n !== 'validate-edge-configuration')) {
            expect(closure(name).has('validate-edge-configuration')).toBe(true);
        }
        expect(deploy.jobs['deploy-edge-functions'].if).toContain("needs.validate-edge-configuration.result == 'success'");
    });

    it('the waiver reaches the boundary only from the gated wrapper: a workflow_call input, not a direct-dispatch input', () => {
        expect(deploy.on.workflow_call.inputs.docs_age_waiver).toMatchObject({ type: 'string', required: false, default: '' });
        expect(deploy.on.workflow_dispatch.inputs.docs_age_waiver).toBeUndefined();
        expect(deploy.on.workflow_dispatch.inputs.emergency_docs_waiver).toBeUndefined();
    });

    it('control: operations that publish no Edge code resolve deploy_edge_functions=false, so docs age never holds them', () => {
        const run = steps[resolve].run;
        expect(run).toMatch(/edge-functions\|migrations-and-edge-functions\|all\) deploy_edge=true/);
        expect(run).toMatch(/migrations\|secrets\|account-closure-only\) deploy_edge=false/);
    });
});
