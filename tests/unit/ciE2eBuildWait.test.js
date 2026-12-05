// e2e shards start after scope and deps-prep, set up their browsers while build runs, and wait in-job for this
// attempt's build to succeed before they download it (scripts/ci-await-upstream-jobs.mjs, UPSTREAM_WAIT=build).
// These tests hold that wait fail closed on every build outcome, hold full-evidence's freshness rule for an e2e
// pass to "finished after build finished", and tie both to ci.yml so neither can drift from the workflow.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { describe, it, expect } from 'vitest';
import {
  UPSTREAM_POLICY, BUILD_WAIT_POLICY, WAITS, E2E_SHARDS, UNIT_SHARDS, evaluateUpstream, awaitUpstream,
} from '../../scripts/ci-await-upstream-jobs.mjs';

const workflow = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const e2e = workflow.jobs.e2e;
const steps = e2e.steps;
const at = (name) => steps.findIndex((s) => s.name === name);
const WAIT_STEP = "Wait for this run's build (fail closed)";

const HEAD = 'a'.repeat(40);
const RUN = 4242;
const bind = { runId: RUN, runAttempt: 1, headSha: HEAD, smokeRequired: 'false' };
const T = (minutes) => new Date(Date.UTC(2026, 11, 3, 12, 0, 0) + minutes * 60_000).toISOString().replace('.000Z', 'Z');
let nextId = 1;
const job = (name, start, end, conclusion = 'success', extra = {}) => ({
  id: nextId++, run_id: RUN, run_attempt: 1, head_sha: HEAD, name,
  status: end === null ? 'in_progress' : 'completed', conclusion: end === null ? null : conclusion,
  started_at: T(start), completed_at: end === null ? null : T(end), ...extra,
});

/** A green attempt with the new graph's timing: e2e starts after deps-prep, before build finishes. */
const greenListing = () => [
  job('scope', 0, 0.4),
  job('deps-prep', 0.4, 1.0),
  job('build', 0.4, 2.6),
  job('edge-tests', 0.4, 1.6),
  job('quality', 0.4, 4.0),
  ...UNIT_SHARDS.map((n) => job(`unit-shard-${n}`, 0.4, 6.0)),
  ...E2E_SHARDS.map((n) => job(`e2e-shard-${n}`, 1.0, 6.5)),
  job('lighthouse-advisory', 2.6, 4.1),
  job('health-check', 6.5, 6.6),
  job('unit-coverage-merge', 6.0, 6.8),
  job('j1d-smoke', 0.4, 0.4, 'skipped'),
];
const set = (jobs, name, patch) => jobs.map((j) => (j.name === name ? { ...j, ...patch } : j));

describe('e2e no longer needs build; it waits for it in-job, fail closed', () => {
  const wait = at(WAIT_STEP);

  it('needs scope and deps-prep only, with actions:read to list this run\'s jobs and checks:read for the fallback', () => {
    expect(e2e.needs).toEqual(['scope', 'deps-prep']);
    expect(e2e.if).toBe("(success() && needs.scope.outputs.full_required == 'true') && needs.scope.outputs.base_only_proof == ''");
    expect(e2e.permissions).toEqual({ actions: 'read', checks: 'read', contents: 'read' });
  });

  it('waits right after setup and right before the build download, and the wait cannot be skipped', () => {
    expect(wait).toBe(at('Setup Environment') + 1);
    expect(steps[wait + 1].name).toBe('Download Build Artifacts');
    expect(steps[wait].if).toBeUndefined();
    expect(steps[wait]['continue-on-error']).toBeUndefined();
    expect(steps[wait].run.trim()).toBe('node scripts/ci-await-upstream-jobs.mjs');
    const fullEvidenceWait = workflow.jobs['full-evidence'].steps.find((s) => s.name === 'Wait for required upstream results (fail closed)');
    expect(steps[wait].env).toEqual({
      GITHUB_TOKEN: '${{ github.token }}',
      EXPECTED_HEAD_SHA: fullEvidenceWait.env.EXPECTED_HEAD_SHA,
      UPSTREAM_WAIT: 'build',
      UPSTREAM_DEADLINE_MINUTES: '12',
      UPSTREAM_POLL_SECONDS: '10',
      UPSTREAM_PROVE_SUITE: '1',
    });
    // The bound blocks well inside the job backstop, so a stuck build is a clear wait failure, not a job timeout.
    expect(Number(steps[wait].env.UPSTREAM_DEADLINE_MINUTES)).toBeLessThan(e2e['timeout-minutes'] - 5);
  });

  it('nothing before the wait reads the build or runs a test', () => {
    const before = JSON.stringify(steps.slice(0, wait));
    for (const marker of ['download-artifact', 'build-artifacts', 'frontend/dist', 'ci:test', 'ci:health-check']) {
      expect({ marker, read: before.includes(marker) }).toEqual({ marker, read: false });
    }
  });

  it('every job that waits for build in-job is held by full-evidence to finish after build, and only those', () => {
    const waitsForBuild = Object.entries(workflow.jobs)
      .filter(([, j]) => (j.steps ?? []).some((s) => s.env?.UPSTREAM_WAIT === 'build'))
      .flatMap(([id, j]) => (j.strategy?.matrix?.shard ?? [null]).map((n) => (n === null ? j.name ?? id : j.name.replace('${{ matrix.shard }}', String(n)))));
    expect(waitsForBuild.sort()).toEqual(E2E_SHARDS.map((n) => `e2e-shard-${n}`).sort());
    expect(Object.keys(UPSTREAM_POLICY.settledAfter).sort()).toEqual(waitsForBuild.sort());
    for (const name of waitsForBuild) expect(UPSTREAM_POLICY.settledAfter[name]).toEqual(['build']);
  });

  it('the build wait requires build only, success, after scope, and nothing else', () => {
    expect(BUILD_WAIT_POLICY.jobs).toEqual([{ job: 'build', names: ['build'], family: 'build', must: 'success' }]);
    expect(BUILD_WAIT_POLICY.needs).toEqual({ build: [workflow.jobs.build.needs].flat() });
    expect(Object.keys(WAITS).sort()).toEqual(['build', 'full-evidence']);
    expect(WAITS['full-evidence'].policy).toBe(UPSTREAM_POLICY);
    expect(WAITS.build.policy).toBe(BUILD_WAIT_POLICY);
  });
});

describe('the in-job build wait decides on this attempt\'s build alone', () => {
  const decide = (jobs) => evaluateUpstream(jobs, bind, BUILD_WAIT_POLICY);
  const early = () => [job('scope', 0, 0.4), job('deps-prep', 0.4, 1.0), job('build', 0.4, null), ...E2E_SHARDS.map((n) => job(`e2e-shard-${n}`, 1.0, null))];

  it('build succeeded: ready, whatever other jobs are doing', () => {
    const jobs = set(set(early(), 'build', { status: 'completed', conclusion: 'success', completed_at: T(2.6) }), 'e2e-shard-1', {});
    expect(decide([...jobs, job('unit-shard-3', 0.4, 2.0, 'failure')])).toMatchObject({ state: 'ready' });
  });

  it('build still running, or not listed yet: wait', () => {
    expect(decide(early())).toMatchObject({ state: 'wait', reasons: ['build: in_progress'] });
    expect(decide(early().filter((j) => j.name !== 'build'))).toMatchObject({ state: 'wait', reasons: ['build: not listed yet'] });
  });

  it.each(['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required'])('build %s: blocked at once', (conclusion) => {
    const jobs = set(early(), 'build', { status: 'completed', conclusion, completed_at: T(2.0) });
    expect(decide(jobs)).toMatchObject({ state: 'blocked', reasons: [`build: ${conclusion}`] });
  });

  it('two build records, or a build from another run, attempt or head: blocked', () => {
    const done = set(early(), 'build', { status: 'completed', conclusion: 'success', completed_at: T(2.6) });
    expect(decide([...done, job('build', 0.4, 2.7)]).state).toBe('blocked');
    for (const patch of [{ run_id: RUN + 1 }, { run_attempt: 2 }, { head_sha: 'b'.repeat(40) }]) {
      expect({ patch, state: decide(set(done, 'build', patch)).state }).toEqual({ patch, state: 'blocked' });
    }
  });

  it('a build that started before this scope finished is an older result: wait, never ready', () => {
    const jobs = set(set(early(), 'build', { status: 'completed', conclusion: 'success', started_at: T(0.2), completed_at: T(2.0) }), 'scope', {});
    expect(decide(jobs)).toMatchObject({ state: 'wait' });
  });

  it('polls until build succeeds, and a build that never finishes blocks at the deadline', async () => {
    const page = (jobs) => ({ status: 200, headers: { get: () => null }, json: async () => ({ total_count: jobs.length, jobs }) });
    const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
    const target = { apiUrl: 'https://api.example', repository: 'o/r', runId: RUN, runAttempt: 1, token: 't', headSha: HEAD, policy: BUILD_WAIT_POLICY };
    let n = 0;
    const finishes = async () => { n += 1; return page(n < 4 ? early() : set(early(), 'build', { status: 'completed', conclusion: 'success', completed_at: T(2.6) })); };
    expect(await awaitUpstream({ ...target, ...clock(), fetchImpl: finishes, deadlineMs: 60_000, intervalMs: 5_000 })).toMatchObject({ state: 'ready', polls: 4 });
    const never = await awaitUpstream({ ...target, ...clock(), fetchImpl: async () => page(early()), deadlineMs: 20_000, intervalMs: 5_000 });
    expect(never).toMatchObject({ state: 'blocked' });
    expect(never.reasons[0]).toBe('deadline reached');
  });
});

describe('full-evidence: an e2e pass counts only if it finished after this build finished', () => {
  const decide = (jobs) => evaluateUpstream(jobs, bind, UPSTREAM_POLICY);

  it('the new timing (e2e started before build finished) is ready', () => {
    expect(decide(greenListing())).toMatchObject({ state: 'ready' });
  });

  it('an e2e pass that finished before build finished is stale: wait, never ready', () => {
    const jobs = set(greenListing(), 'e2e-shard-2', { completed_at: T(2.5) });
    expect(decide(jobs)).toMatchObject({ state: 'wait', reasons: ['e2e-shard-2: passed before its upstream build finished (older result)'] });
  });

  it('an e2e failure in this round blocks at once, even if it ended before build finished', () => {
    for (const end of [1.5, 2.5, 6.5]) {
      const jobs = set(greenListing(), 'e2e-shard-3', { conclusion: 'failure', completed_at: T(end) });
      expect({ end, decision: decide(jobs) }).toMatchObject({ end, decision: { state: 'blocked', reasons: ['e2e-shard-3: failure'] } });
    }
  });

  it('an e2e failure that ended before this build even started is from an earlier round: wait for its re-run', () => {
    const jobs = set(set(greenListing(), 'build', { started_at: T(3.0), completed_at: T(5.0) }), 'e2e-shard-1', { conclusion: 'failure', started_at: T(1.0), completed_at: T(2.0) });
    const decision = decide(jobs);
    expect(decision.state).toBe('wait');
    expect(decision.reasons).toContain('e2e-shard-1: ended before its upstream build started (older result)');
    expect(decision.reasons.some((r) => r.startsWith('e2e-shard-1: failure'))).toBe(false);
  });

  it('a failed or missing build still blocks or waits as before', () => {
    expect(decide(set(greenListing(), 'build', { conclusion: 'failure' })).state).toBe('blocked');
    expect(decide(greenListing().filter((j) => j.name !== 'build')).state).toBe('wait');
    expect(decide([...greenListing(), job('build', 0.4, 2.7)]).state).toBe('blocked');
  });
});

describe('the command runs as the entry from any checkout path', () => {
  // import.meta.url is URL-encoded: a raw `file://${argv[1]}` entry check is false from a path with a space, %, # or
  // non-ASCII character, and both scripts would then exit 0 having done nothing. Copy each into such a path and require
  // that it reaches main (a deliberately bad setting makes main fail loudly, so reaching it is observable).
  const odd = () => mkdtempSync(path.join(tmpdir(), 'ci entry %20 #é '));
  const runFrom = (dir, script, env) => {
    mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    copyFileSync(script, path.join(dir, 'scripts', path.basename(script)));
    return spawnSync(process.execPath, [path.join(dir, 'scripts', path.basename(script))], { encoding: 'utf8', cwd: dir, env: { PATH: process.env.PATH, ...env } });
  };

  it('the upstream wait reaches main (and fails closed) from a path with a space, %, # and é', () => {
    const dir = odd();
    try {
      const out = runFrom(dir, 'scripts/ci-await-upstream-jobs.mjs', { UPSTREAM_WAIT: 'everything' });
      expect(out.status).toBe(1);
      expect(out.stdout).toContain('::error::upstream wait: unknown UPSTREAM_WAIT');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('the bounded lint reaches main (and fails on a bad setting) from the same kind of path', () => {
    const dir = odd();
    try {
      const out = runFrom(dir, 'scripts/lint-in-bounded-batches.mjs', { LINT_CONCURRENCY: 'all' });
      expect(out.status).not.toBe(0);
      expect(out.stderr).toContain('LINT_CONCURRENCY must be an integer from 1 to 4');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('importing either script does not run it', async () => {
    const lint = await import('../../scripts/lint-in-bounded-batches.mjs');
    expect(typeof lint.lintConcurrency).toBe('function');
    expect(typeof WAITS).toBe('object');
  });
});

describe('the command refuses an unknown wait', () => {
  const runCli = (env) => spawnSync(process.execPath, ['scripts/ci-await-upstream-jobs.mjs'], {
    encoding: 'utf8', env: { PATH: process.env.PATH, UPSTREAM_DEADLINE_MINUTES: '1', UPSTREAM_POLL_SECONDS: '2', ...env },
  });

  it('an unknown UPSTREAM_WAIT exits 1 before reading anything', () => {
    const out = runCli({ UPSTREAM_WAIT: 'everything' });
    expect(out.status).toBe(1);
    expect(out.stdout).toContain('::error::upstream wait: unknown UPSTREAM_WAIT');
  });

  it('the build wait with no token or head exits 1 and names the e2e shard as what it skips', () => {
    const out = runCli({ UPSTREAM_WAIT: 'build', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1' });
    expect(out.status).toBe(1);
    expect(out.stdout).toContain("::error::this run's build did not succeed for this run, attempt and head; skipping the e2e shard (missing token)");
  });
});
