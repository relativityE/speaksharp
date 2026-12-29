// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import { describe, it, expect } from 'vitest';
import { isDocsLaneChange } from '../../scripts/ci-change-scope.mjs';

const jobs = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8')).jobs;

describe('single core engineering lane', () => {
  it('retires both partial draft jobs and the static guard; Ready and drafts use full requirement', () => {
    expect(jobs['docs-evidence']).toBeUndefined();
    expect(jobs['draft-checks']).toBeUndefined();
    expect(jobs.scope.outputs.docs_lane).toBeUndefined();
    expect(jobs.scope.steps.find(s => s.name === 'Classify Change').env.FORCE_FULL).toBe('true');
    expect(jobs.scope.steps.some(s => s.id === 'docs_guard')).toBe(false);
    for (const job of ['quality', 'deps-prep', 'unit-shard', 'unit-coverage-merge', 'edge-tests', 'build', 'health-check', 'e2e', 'full-evidence']) {
      expect(jobs[job].if).toContain("needs.scope.outputs.full_required == 'true'");
      expect(jobs[job].if).not.toContain('docs_lane');
    }
    expect(jobs.report.needs).not.toContain('draft-checks');
    expect(jobs.report.needs).not.toContain('docs-evidence');
    const edgeSteps = jobs['edge-tests'].steps;
    const edgeTests = edgeSteps.findIndex(s => s.run === 'pnpm test:edge');
    const billingTests = edgeSteps.filter(s => s.run === 'pnpm test:billing-qualification');
    expect(edgeTests).toBeGreaterThanOrEqual(0);
    expect(billingTests).toHaveLength(1);
    expect(edgeSteps[edgeTests + 1]).toEqual({ name: 'Run Billing Qualification Contract Tests', run: 'pnpm test:billing-qualification' });
  });
  it('lists both sides of a rename in the exact CI comparison (real git)', () => {
    // Codex P1 on e302468: with rename detection, code renamed to Markdown listed only the Markdown destination.
    // The scope job resolves the same diff in Node (resolveCiComparison, shared with the quality writer); take its exact git
    // arguments from the step and run them below against the same real-git rename.
    const scopeRun = jobs.scope.steps.find((s) => s.id === 'smoke_scope').run;
    const scopeCall = scopeRun.match(/git\('diff',((?:'[^']*',)+)base,head\)/);
    expect(scopeCall, 'scope step computes changed.txt from one git diff call').not.toBeNull();
    const scopeArgs = [...scopeCall[1].matchAll(/'([^']*)'/g)].map((m) => m[1]);
    expect(scopeArgs).toEqual(['--no-renames', '--name-only', '-z']);
    expect(scopeRun).toContain('changed.txt');
    const repo = mkdtempSync(join(tmpdir(), 'docs-lane-rename-'));
    const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    try {
      git('init', '-q');
      git('config', 'diff.renames', 'copies');
      mkdirSync(join(repo, 'tests/e2e'), { recursive: true });
      writeFileSync(join(repo, 'tests/e2e/flow.e2e.spec.ts'), 'export const steps = ["sign in", "delete account", "remount"];\n'.repeat(20));
      git('add', '-A'); git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD').stdout.trim();
      mkdirSync(join(repo, 'docs'), { recursive: true });
      git('mv', 'tests/e2e/flow.e2e.spec.ts', 'docs/retired.md'); git('commit', '-qm', 'rename');
      const scoped = git('diff', ...scopeArgs, base, 'HEAD');
      expect(scoped.status).toBe(0);
      const scopeChanged = scoped.stdout.split('\0').filter(Boolean);
      expect(scopeChanged.sort()).toEqual(['docs/retired.md', 'tests/e2e/flow.e2e.spec.ts']);
      expect(isDocsLaneChange(scopeChanged)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });


  it('refuses a partial or skipped core report even if legacy lane results are green', () => {
    const step = jobs.report.steps.find(s => s.name === 'Enforce Selected Lane');
    const good = { ...process.env, SCOPE_RESULT:'success', FULL_REQUIRED:'true',
      QUALITY_RESULT:'success', UNIT_RESULT:'success', EDGE_RESULT:'success', BUILD_RESULT:'success',
      HEALTH_RESULT:'success', E2E_RESULT:'success', EVIDENCE_RESULT:'success', CORE_CI_REQUIRED:'true',
      DOMAIN_SCAN_REQUIRED:'true', DOMAIN_HOSTED_REQUIRED:'false',
      SCA_RESULT:'success', DOMAIN_SCAN_RESULT:'success',
      BASE_ONLY_PROOF:'' };
    const run = changes => spawnSync('bash', ['-c',step.run], { env:{ ...good,...changes }, encoding:'utf8' }).status;
    expect(run({})).toBe(0);
    expect(run({FULL_REQUIRED:'false',DOCS_LANE:'true',DOCS_RESULT:'success',DRAFT_RESULT:'success'})).not.toBe(0);
    for (const key of ['QUALITY_RESULT','UNIT_RESULT','EDGE_RESULT','BUILD_RESULT','HEALTH_RESULT','E2E_RESULT','EVIDENCE_RESULT']) {
      for (const value of ['failure','skipped','cancelled','']) expect(run({[key]:value})).not.toBe(0);
    }
  });
});
