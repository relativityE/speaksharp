import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { UNIT_SHARDS } from '../../scripts/ci-await-upstream-jobs.mjs';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';

// The unit stage's shard count lives in three places that must agree: the matrix, the shard command's total, and
// the count unit-coverage-merge expects (merge-coverage.mjs and ci-unit-partition-check.mjs fail closed on a missing
// shard only if they know how many to expect). A matrix resized without the others would run every file but
// partition them for the wrong total, so files could be dropped or duplicated across shards.
const workflow = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const shardJob = workflow.jobs['unit-shard'];
const mergeJob = workflow.jobs['unit-coverage-merge'];
const matrix = shardJob.strategy.matrix.shard;

describe('unit shard count', () => {
  it('the matrix is 1..N with no gaps or repeats', () => {
    expect(matrix).toEqual(Array.from({ length: matrix.length }, (_, i) => i + 1));
  });

  it('the shard job and the merge job both expect exactly the matrix size', () => {
    expect(shardJob.env.UNIT_SHARDS).toBe(String(matrix.length));
    expect(mergeJob.env.UNIT_SHARDS).toBe(String(matrix.length));
  });

  it('each shard partitions for the matrix size, not a hard-coded total', () => {
    const run = shardJob.steps.find((s) => s.name === 'Run Unit Shard Execution').run;
    expect(run).toBe('pnpm ci:unit:shard ${{ matrix.shard }} "$UNIT_SHARDS"');
  });

  it('the full-evidence wait and release qualification name every shard', () => {
    expect([...UNIT_SHARDS]).toEqual(matrix);
    for (const shard of matrix) expect(REQUIRED_RELEASE_JOBS).toContain(`unit-shard-${shard}`);
  });

  it('the committed scheduling hints come from at least two real runs', () => {
    const hints = JSON.parse(readFileSync('scripts/ci-unit-durations.json', 'utf8'));
    expect(hints.source.runs.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(hints.durationsMs).length).toBeGreaterThan(0);
  });
});
