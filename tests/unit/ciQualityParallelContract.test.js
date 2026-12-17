import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import yaml from 'js-yaml';
import { describe, it, expect } from 'vitest';
import { REQUIRED_JOBS } from '../../scripts/ci-merge-qualification.mjs';
import { UPSTREAM_POLICY } from '../../scripts/ci-await-upstream-jobs.mjs';

const workflow = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const quality = workflow.jobs.quality;
const coverage = workflow.jobs['unit-coverage-merge'];
const guard = coverage.steps.find((step) => step.name === 'Require Upstream Success');

describe('parallel quality preserves required merge evidence', () => {
  it('starts the identical quality command after scope, without waiting for tests', () => {
    expect(quality.needs).toBe('scope');
    // #1837: both ordinary full and docs lanes run the identical quality gate.
    // Only the scope job's explicit verified reuse proof can suppress the duplicate run.
    expect(workflow.jobs.scope.outputs.base_only_proof).toBe('${{ steps.base_only.outputs.proof }}');
    expect(quality.if).toBe("(needs.scope.outputs.full_required == 'true' || needs.scope.outputs.docs_lane == 'true') && needs.scope.outputs.base_only_proof == ''");
    expect(quality.steps.filter((step) => step.run === 'pnpm quality')).toHaveLength(1);
    expect(coverage.steps.some((step) => step.run === 'pnpm quality')).toBe(false);
    expect(quality.steps.find((step) => step.uses === 'actions/checkout@v6').with?.ref).toBeUndefined();
    expect(quality.steps.find((step) => step.run === 'pnpm quality')['continue-on-error']).toBeUndefined();
  });

  it('keeps quality upstream of the existing required coverage gate and report', () => {
    expect(coverage.needs).toEqual(['scope', 'unit-shard', 'quality']);
    expect(guard.env.QUALITY_RESULT).toBe('${{ needs.quality.result }}');
    // full-evidence needs the coverage merge and verifies the same upstream results in-job (ciFullEvidenceUpstreamWait.test.js).
    const required = (policy) => policy.jobs.filter((e) => e.must === 'success' && !e.onlyWhen).map((e) => e.job);
    expect(workflow.jobs['full-evidence'].needs).toContain('unit-coverage-merge');
    expect(required(UPSTREAM_POLICY)).toContain('unit-coverage-merge');
    // Dropped-job control: a wait list without the coverage merge is caught.
    expect(required({ jobs: UPSTREAM_POLICY.jobs.filter((e) => e.job !== 'unit-coverage-merge') })).not.toContain('unit-coverage-merge');
    expect(workflow.jobs.report.needs).toContain('unit-coverage-merge');
  });

  it('executes the real shell guard and rejects failed, skipped, cancelled or absent quality', () => {
    for (const result of ['failure', 'skipped', 'cancelled', '', 'neutral']) {
      const run = spawnSync('bash', ['-c', guard.run], {
        env: { ...process.env, UNIT_RESULT: 'success', QUALITY_RESULT: result }, encoding: 'utf8',
      });
      expect(run.status).not.toBe(0);
    }
    expect(spawnSync('bash', ['-c', guard.run], {
      env: { ...process.env, UNIT_RESULT: 'success', QUALITY_RESULT: 'success' },
    }).status).toBe(0);
    for (const result of ['failure', 'skipped', 'cancelled']) {
      expect(spawnSync('bash', ['-c', guard.run], {
        env: { ...process.env, UNIT_RESULT: result, QUALITY_RESULT: 'success' },
      }).status).not.toBe(0);
    }
  });

  // #1837 (Sam): quality is required directly, not only through unit-coverage-merge.
  it('requires quality directly in merge qualification and in the report', () => {
    expect(REQUIRED_JOBS).toContain('quality');
    expect(workflow.jobs['merge-qualification'].needs).toEqual(expect.arrayContaining([...REQUIRED_JOBS, 'review-qualification']));
    expect(workflow.jobs.report.needs).toContain('quality');
    const step = workflow.jobs.report.steps.find((s) => s.name === 'Enforce Selected Lane');
    expect(step.env.QUALITY_RESULT).toBe('${{ needs.quality.result }}');
    const ok = { SCOPE_RESULT: 'success', UNIT_RESULT: 'success', EDGE_RESULT: 'success', BUILD_RESULT: 'success', HEALTH_RESULT: 'success',
      E2E_RESULT: 'success', EVIDENCE_RESULT: 'success', DOCS_RESULT: 'success', DRAFT_RESULT: 'success', QUALITY_RESULT: 'success',
        CORE_CI_REQUIRED: 'true', DOMAIN_SCAN_REQUIRED: 'true', DOMAIN_HOSTED_REQUIRED: 'false', U3_REQUIRED: 'true',
        SCA_RESULT: 'success', DOMAIN_SCAN_RESULT: 'success', U3_PREP_RESULT: 'success', U3_RESULT: 'success', };
    const lane = (lanes, quality) => spawnSync('bash', ['-c', step.run], { env: { ...process.env, ...ok, ...lanes, QUALITY_RESULT: quality } }).status;
    for (const lanes of [{ FULL_REQUIRED: 'true', DOCS_LANE: 'false' }, { FULL_REQUIRED: 'false', DOCS_LANE: 'true' }]) {
      expect(lane(lanes, 'success')).toBe(0);
      for (const result of ['failure', 'skipped', 'cancelled', '']) expect(lane(lanes, result)).not.toBe(0);
    }
  });
});
