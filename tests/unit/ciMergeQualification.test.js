// CI-GATE (#1328) — falsification for fail-closed merge qualification.
//
// Each case below is a way the previous aggregation could report a mergeable run while nothing ran.
// Two of the fixtures are REAL captured job sets rather than invented ones, because the defect this
// guards against already reached production twice and the genuine article is stronger evidence than
// anything hand-written.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  evaluateMergeQualification,
  formatPostMergeVerification,
  formatQualification,
  REQUIRED_JOBS,
} from '../../scripts/ci-merge-qualification.mjs';

/** A full lane where everything ran — real shape of main push run 32744959454 at e1b07886, plus the parallel quality job (#1837). */
const ALL_SUCCESS = {
  scope: 'success', build: 'success', quality: 'success', 'edge-tests': 'success', 'unit-shard': 'success',
  'unit-coverage-merge': 'success', e2e: 'success', 'health-check': 'success', 'full-evidence': 'success',
  'draft-checks': 'skipped', 'deps-prep': 'success', 'lighthouse-advisory': 'success', report: 'success',
};

/**
 * REAL SPECIMEN — Draft PR run 32742595731 on head 3bf41d27 (PR #1335).
 * Workflow-level conclusion: success. Jobs that actually executed: scope, draft-checks, report.
 * Every substantive job was skipped. This exact shape is what merged #1306 onto a red main.
 */
const REAL_FALSE_GREEN_32742595731 = {
  scope: 'success', 'draft-checks': 'success', 'deps-prep': 'skipped', build: 'skipped',
  'edge-tests': 'skipped', 'lighthouse-advisory': 'skipped', 'unit-shard': 'skipped',
  'unit-coverage-merge': 'skipped', 'health-check': 'skipped', e2e: 'skipped',
  'full-evidence': 'skipped', report: 'success',
};

const withRequired = (overrides) => ({ ...ALL_SUCCESS, ...overrides });

describe('CI-GATE merge qualification', () => {
  it('CASE 1 — every required job success on a full lane: QUALIFIED', () => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: ALL_SUCCESS });
    expect(d.reasons).toEqual([]);
    expect(d.qualified).toBe(true);
  });

  it('CASE 2 — one required job skipped: NOT qualified', () => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ e2e: 'skipped' }) });
    expect(d.qualified).toBe(false);
    expect(d.reasons).toContain('e2e:skipped');
  });

  it('CASE 3 — one required job cancelled: NOT qualified', () => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ build: 'cancelled' }) });
    expect(d.qualified).toBe(false);
    expect(d.reasons).toContain('build:cancelled');
  });

  it('CASE 4 — one required job failed: NOT qualified', () => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ 'edge-tests': 'failure' }) });
    expect(d.qualified).toBe(false);
    expect(d.reasons).toContain('edge-tests:failure');
  });

  it('CASE 5 — a required job MISSING from needs entirely: NOT qualified', () => {
    // Silently dropping a job from `needs:` must break qualification, not disappear from it.
    const results = { ...ALL_SUCCESS };
    delete results['full-evidence'];
    const d = evaluateMergeQualification({ fullRequired: 'true', results });
    expect(d.qualified).toBe(false);
    expect(d.reasons).toContain('full-evidence:missing');
  });

  it('CASE 6 — draft partial lane where draft-checks alone succeeded: NOT qualified', () => {
    const d = evaluateMergeQualification({
      fullRequired: 'false',
      results: { scope: 'success', 'draft-checks': 'success', report: 'success' },
    });
    expect(d.qualified).toBe(false);
    expect(d.reasons).toContain('full_lane_not_required:draft_or_partial_run_is_not_merge_qualified');
    // ...and the substantive jobs are reported individually as missing, not glossed over.
    expect(d.reasons).toContain('build:missing');
    expect(d.reasons).toContain('e2e:missing');
  });

  it('CASE 7 — REAL specimen 32742595731 (workflow said success) is REJECTED', () => {
    const d = evaluateMergeQualification({ fullRequired: 'false', results: REAL_FALSE_GREEN_32742595731 });
    expect(d.qualified).toBe(false);
    // Every substantive job must be named in the rejection, so the operator sees what did not run.
    for (const job of ['build', 'edge-tests', 'unit-shard', 'unit-coverage-merge', 'e2e', 'health-check', 'full-evidence']) {
      expect(d.reasons).toContain(`${job}:skipped`);
    }
    // The two jobs that DID succeed must not launder the run.
    expect(d.reasons.some(r => r.startsWith('draft-checks'))).toBe(false);
    expect(REQUIRED_JOBS).not.toContain('draft-checks');
    expect(REQUIRED_JOBS).not.toContain('report');
  });

  // ---- Mutation resistance: an aggregator loosened to accept non-success work must fail here ----

  it('ONLY the literal "success" qualifies — every other GitHub conclusion is rejected', () => {
    // Kills the family of mutants that accept 'skipped', 'neutral', 'success-ish' truthiness, etc.
    for (const bad of ['skipped', 'cancelled', 'failure', 'neutral', 'timed_out', 'action_required', 'stale', 'SUCCESS', 'Success', 'true', '1']) {
      const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ e2e: bad }) });
      expect(d.qualified, `conclusion "${bad}" must not qualify`).toBe(false);
    }
  });

  it('null / empty / undefined results are rejected, and a non-object results is not treated as clean', () => {
    for (const bad of [null, undefined, '']) {
      const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ build: bad }) });
      expect(d.qualified).toBe(false);
    }
    for (const notAMap of [null, undefined, 'success', 42, ['success']]) {
      const d = evaluateMergeQualification({ fullRequired: 'true', results: notAMap });
      expect(d.qualified, `results=${JSON.stringify(notAMap)} must fail closed`).toBe(false);
    }
  });

  it('an empty required set cannot be used to wave a run through', () => {
    // Guards the mutant that empties REQUIRED_JOBS: with no required jobs the loop finds nothing to
    // complain about, so the full-lane gate must still stand on its own.
    const d = evaluateMergeQualification({ fullRequired: 'false', results: {}, required: [] });
    expect(d.qualified).toBe(false);
  });

  it.each(['failure', 'skipped', 'cancelled'])('#1837 quality %s does not qualify, whatever unit-coverage-merge says', (result) => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ quality: result }) });
    expect(d.qualified).toBe(false);
  });

  it('REQUIRED_JOBS covers every substantive lane and is immutable', () => {
    for (const job of ['scope', 'build', 'quality', 'edge-tests', 'unit-shard', 'unit-coverage-merge', 'e2e', 'health-check', 'full-evidence']) {
      expect(REQUIRED_JOBS).toContain(job);
    }
    expect(Object.isFrozen(REQUIRED_JOBS)).toBe(true);
  });

  it('formats a rejection that names the failing job', () => {
    const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ e2e: 'skipped' }) });
    const text = formatQualification(d);
    expect(text).toContain('FAIL  e2e: skipped');
    expect(text).toContain('NOT MERGE-QUALIFIED');
  });

  it('a successful post-merge push reports verification without minting merge authority', () => {
    const text = formatPostMergeVerification(
      evaluateMergeQualification({ fullRequired: 'true', results: ALL_SUCCESS }),
    );
    expect(text).toContain('POST-MERGE VERIFIED');
    expect(text).not.toContain('MERGE-QUALIFIED');
  });

  it('a failed post-merge push remains visibly failed', () => {
    const text = formatPostMergeVerification(
      evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ e2e: 'failure' }) }),
    );
    expect(text).toContain('POST-MERGE VERIFICATION FAILED');
    expect(text).toContain('e2e:failure');
  });

  // ---- The workflow must actually consume the decision ----

  it('ci.yml wires a merge-qualification job that feeds every required job into the evaluator', () => {
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
    const gate = ci.jobs['merge-qualification'];
    const evaluator = gate.steps.find(step => step.name === 'Evaluate merge qualification (fail closed)');
    expect(evaluator.run).toContain('scripts/ci-merge-qualification.mjs');
    expect(evaluator.env.RESULTS).toBe('${{ toJSON(needs) }}');
    expect(gate.needs).toEqual(expect.arrayContaining(REQUIRED_JOBS));
    // A selected lane still checks failed/skipped/cancelled upstream jobs, while no supplemental run can qualify.
    expect(gate.if).toBe("${{ always() && (github.event_name != 'pull_request' || github.base_ref == 'main') }}");
  });

  // #1313 — the image-skew failure presented as shards dying in Setup Environment before any test ran.
  // The compatibility routing must never become a way for a shard to go missing quietly: whether a shard
  // family fails outright, is skipped, or is dropped from `needs:` entirely, the run stays unqualified.
  describe.each(['unit-shard', 'e2e'])('shard family "%s" must carry the run, never bypass it', (shard) => {
    it.each(['failure', 'skipped', 'cancelled'])('%s does not qualify', (result) => {
      const d = evaluateMergeQualification({ fullRequired: 'true', results: withRequired({ [shard]: result }) });
      expect(d.qualified).toBe(false);
      expect(d.reasons).toContain(`${shard}:${result}`);
    });
    it('a shard family missing from the results map entirely does not qualify', () => {
      const results = { ...ALL_SUCCESS };
      delete results[shard];
      const d = evaluateMergeQualification({ fullRequired: 'true', results });
      expect(d.qualified).toBe(false);
      expect(d.reasons).toContain(`${shard}:missing`);
    });
  });

});

import { applicableSpecializedJobs, verifySpecializedQualification, DB_JOB_NAMES, STT_JOB_NAMES } from '../../scripts/ci-merge-qualification.mjs';
import { SHARED_PATHS as DB_SHARED, SUITE_PATHS } from '../../scripts/db-contract-matrix-scope.mjs';
import { SHARED_SCOPE_PATHS as STT_SHARED, LANE_PATHS } from '../../scripts/stt-evidence-workflow-scope.mjs';

describe('applicable independent DB/STT workflows are load-bearing', () => {
  const repository = 'example/speak';
  const repositoryId = 1030860260;
  const prNumber = 2324;
  const headSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const args = { repository, prNumber, headSha, baseSha };
  const repo = { full_name: repository, id: repositoryId };
  const create = (files = [{ filename: 'frontend/src/services/SpeechRuntimeController.ts' }]) => ({
    pull: {
      number: prNumber, state: 'open', draft: false, changed_files: files.length,
      head: { sha: headSha, repo }, base: { sha: baseSha, ref: 'main', repo },
    },
    files,
  });
  const time = ['2026-12-26T22:05:13Z', '2026-12-26T22:06:13Z', '2026-12-26T22:09:04Z'];
  function fixture(file, id, expected) {
    const run = {
      id, path: '.github/workflows/' + file, run_attempt: 1, repository: repo, head_repository: repo, event: 'pull_request',
      head_sha: headSha, status: 'completed', conclusion: 'success', created_at: time[0], run_started_at: time[0], updated_at: time[2],
      pull_requests: [{ number: prNumber, head: { sha: headSha, repo }, base: { sha: baseSha, ref: 'main', repo } }],
    };
    return { file, run, list: [run], jobs: expected.map((name, index) => ({
      id: id * 100 + index, name, run_id: id, run_attempt: 1, head_sha: headSha,
      status: 'completed', conclusion: 'success', started_at: time[1], completed_at: time[2],
    })) };
  }
  const response = (key, values) => ({ total_count: values.length, [key]: values });
  const baseUrl = '/repos/' + repository;
  const pullPath = baseUrl + '/pulls/' + prNumber;
  function fake(overrides = {}) {
    const context = create(overrides.files);
    const scopes = applicableSpecializedJobs(context.files.flatMap(f => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]));
    const records = Object.entries(scopes).map(([file, names], index) => fixture(file, index+42, names));
    const reads = [];
    return {
      context, records, reads,
      read: async path => {
        reads.push(path);
        if (path === pullPath) return context.pull;
        if (path.startsWith(pullPath + '/files?')) return context.files;
        for (const record of records) {
          const listPath = baseUrl + '/actions/workflows/' + record.file + '/runs?event=pull_request&head_sha=' + headSha + '&per_page=100';
          if (path === listPath) return response('workflow_runs', record.list);
          const attemptPath = baseUrl + '/actions/runs/' + record.run.id + '/attempts/' + record.run.run_attempt;
          if (path === attemptPath) return record.attempt ?? record.run;
          if (path === attemptPath + '/jobs?per_page=100') return response('jobs', record.jobs);
        }
        throw new Error('unexpected endpoint');
      },
    };
  }
  const runCheck = f => verifySpecializedQualification({ ...args, read: f.read });

  it('separates non-applicable paths, DB-only, STT-only, and both', () => {
    expect(applicableSpecializedJobs(['USER_GUIDE.md'])).toEqual({});
    expect(Object.keys(applicableSpecializedJobs(['scripts/lib/testExecutionEvidence.mjs']))).toEqual(['db-contract-matrix.yml']);
    expect(applicableSpecializedJobs(['frontend/src/services/transcription/TranscriptionService.ts'])).toEqual({
      'stt-evidence.yml': ['scope', 'private-v2-production-worker-one-thread-request-config'],
    });
    expect(Object.keys(applicableSpecializedJobs(['frontend/src/services/SpeechRuntimeController.ts']))).toEqual(['db-contract-matrix.yml','stt-evidence.yml']);
    expect(() => applicableSpecializedJobs([])).toThrow('specialized-scope-unknown');
  });

  it('scope trigger unions and selected job names are in parity with existing YAML (no skipped/missing matrix members)', () => {
    const db = parse(readFileSync('.github/workflows/db-contract-matrix.yml', 'utf8'));
    const stt = parse(readFileSync('.github/workflows/stt-evidence.yml', 'utf8'));
    expect(new Set(db.on.pull_request.paths)).toEqual(new Set([...DB_SHARED, ...Object.values(SUITE_PATHS).flat()]));
    expect(new Set(stt.on.pull_request.paths)).toEqual(new Set([...STT_SHARED, ...Object.values(LANE_PATHS).flat()]));
    const allJobNames = (jobs, id) => {
      const job = jobs[id];
      if (!job.strategy?.matrix) return [job.name ?? id];
      const [key, values] = Object.entries(job.strategy.matrix)[0];
      expect(Object.keys(job.strategy.matrix)).toHaveLength(1);
      return values.map(value => job.name.replace('${{ matrix.' + key + ' }}', String(value)));
    };
    const dbGroups = Object.fromEntries(Object.keys(SUITE_PATHS).map(lane => [lane,
      lane === 'account_closure' ? ['account_closure_proof','account_closure_save-journal-cleanup','account_closure_run-owned-auth'] : [lane],
    ]));
    expect(Object.keys(db.jobs).sort()).toEqual(['scope', ...Object.values(dbGroups).flat()].sort());
    for (const [lane, ids] of Object.entries(dbGroups))
      expect(DB_JOB_NAMES[lane]).toEqual(ids.flatMap(id => allJobNames(db.jobs, id)));
    expect(STT_JOB_NAMES).toEqual({corpus:allJobNames(stt.jobs, 'corpus-lane'), worker:allJobNames(stt.jobs, 'private-v2-production-worker')});
  });

  it('irrelevant source does not wait for or require unrelated workflow runs', async () => {
    const f = fake({ files: [{filename:'USER_GUIDE.md'}] });
    expect(await runCheck(f)).toMatchObject({qualified:true, scopes:[]});
    expect(f.reads.every(path => path.startsWith(pullPath))).toBe(true);
  });

  it('uses both exact current PR workflows and each selected job only', async () => {
    const f = fake();
    expect(await runCheck(f)).toMatchObject({qualified:true, scopes:['db-contract-matrix.yml','stt-evidence.yml']});
    expect(f.reads.some(path=>path.includes('/attempts/1/jobs?'))).toBe(true);
  });

  it('uses old rename path for scope (GitHub path filtering cannot silently omit an applicable test)', async () => {
    const f = fake({files:[{filename:'archive/old.ts',status:'renamed',previous_filename:'frontend/src/services/SpeechRuntimeController.ts'}]});
    expect(await runCheck(f)).toMatchObject({qualified:true, scopes:['db-contract-matrix.yml','stt-evidence.yml']});
  });

  it.each(['skipped','cancelled','failure','neutral','timed_out'])('success run with selected job %s refuses', async bad => {
    const f = fake();
    f.records[0].jobs[1].conclusion = bad;
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-required-job-not-green'});
  });
  it.each(['missing','wrong attempt','wrong head','all lanes skipped'])('does not accept successful wrapper with %s', async issue => {
    const f = fake();
    if (issue === 'missing') f.records[0].jobs.pop();
    if (issue === 'wrong attempt') f.records[0].jobs[0].run_attempt = 2;
    if (issue === 'wrong head') f.records[0].jobs[0].head_sha = baseSha;
    if (issue === 'all lanes skipped') for (const job of f.records[0].jobs.slice(1)) job.conclusion = 'skipped';
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-required-job-not-green'});
  });
  it('a job that omits run_attempt is bound by the attempt it was asked for; any other value refuses', async () => {
    const omitted = fake();
    for (const record of omitted.records) for (const job of record.jobs) delete job.run_attempt;
    expect(await runCheck(omitted)).toMatchObject({qualified:true});
    for (const attempt of [2, 0, null, '1', undefined]) {
      const f = fake();
      f.records[0].jobs[0].run_attempt = attempt;
      expect({ attempt, ...await runCheck(f) }).toMatchObject({attempt,qualified:false,reason:'specialized-required-job-not-green'});
    }
  });
  it.each(['head','base','branch','PR','repository','attempt'])('refuses a run bound to wrong %s', async issue => {
    const f = fake();
    const record = f.records[0];
    if (issue === 'head') record.run.head_sha = baseSha;
    if (issue === 'base') record.run.pull_requests[0].base.sha = headSha;
    if (issue === 'branch') record.run.pull_requests[0].base.ref = 'other';
    if (issue === 'PR') record.run.pull_requests[0].number += 1;
    if (issue === 'repository') record.run.head_repository = {...repo,id:42};
    if (issue === 'attempt') record.run.run_attempt = null;
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-run-misbound'});
  });
  it('accepts an attempt record whose own updated_at differs by a second from the unchanged listed run', async () => {
    const f = fake();
    for (const record of f.records) record.attempt = {...record.run, updated_at: '2026-12-26T22:09:05Z'};
    expect(await runCheck(f)).toMatchObject({qualified:true});
  });
  it.each([['id',999],['run_attempt',2],['status','in_progress'],['conclusion','failure'],['head_sha',baseSha]])(
    'still refuses an attempt record whose %s differs from the listed run', async (field, value) => {
      const f = fake();
      f.records[0].attempt = {...f.records[0].run, [field]: value};
      expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-attempt-misbound'});
    });
  it.each([['updated_at','2026-12-26T22:09:06Z','specialized-run-moved'],['id',999,'specialized-attempt-misbound'],
    ['run_attempt',2,'specialized-attempt-misbound'],['status','in_progress','specialized-attempt-misbound'],
    ['conclusion','failure','specialized-attempt-misbound'],['head_sha',baseSha,'specialized-attempt-misbound']])(
    'refuses when %s of the attempt record changes after its jobs were read', async (field, value, reason) => {
      const f = fake();
      const [record] = f.records;
      let details = 0;
      const read = async path => {
        if (path.endsWith('/runs/' + record.run.id + '/attempts/1') && ++details === 2) return {...record.run, [field]: value};
        return f.read(path);
      };
      expect(await runCheck({...f, read})).toMatchObject({qualified:false,reason});
      expect(details).toBe(2);
    });
  it('still waits when the listed run itself moves between the two list readings', async () => {
    const f = fake();
    const [record] = f.records;
    const moved = {...record.run, updated_at: '2026-12-26T22:09:05Z'};
    let lists = 0;
    const read = async path => {
      if (path.includes('/workflows/' + record.file + '/runs?') && ++lists === 2) return response('workflow_runs', [moved]);
      return f.read(path);
    };
    expect(await runCheck({...f, read})).toMatchObject({qualified:false,reason:'specialized-run-moved'});
  });
  it('refuses newest failed run even when older exact success exists', async () => {
    const f = fake();
    const record = f.records[0];
    record.list.push({...record.run,id:99,created_at:time[1],conclusion:'failure'});
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-run-not-green'});
  });
  it('fails closed on missing or malformed PR file list', async () => {
    const f = fake();
    f.context.pull.changed_files = 2;
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-evidence-unreadable'});
  });
  it('fails closed on missing applicable workflow, with bounded wait', async () => {
    const f = fake(); f.records[0].list = [];
    let timeMs = 0;
    let sleeps = 0;
    const d = await verifySpecializedQualification({...args, read:f.read, waitMs:100, intervalMs:50,
      now:()=>timeMs, sleep:async ms=>{ timeMs += ms; sleeps++; }});
    expect(d).toMatchObject({qualified:false,reason:'specialized-run-missing'});
    expect(sleeps).toBe(2);
  });
  it('does not approve pending relevant workflow, even if an older run passed', async () => {
    const f = fake();
    const past = f.records[0].run;
    f.records[0].list.push({...past,id:99,created_at:time[1],status:'in_progress',conclusion:null});
    expect(await runCheck(f)).toMatchObject({qualified:false,reason:'specialized-run-pending'});
  });
  it('waits for current pending workflow and proceeds only after exact green', async () => {
    const f = fake();
    f.records[0].run.status='in_progress';
    let timeMs=0, sleeps=0;
    const d = await verifySpecializedQualification({...args,read:f.read,waitMs:100,intervalMs:50,now:()=>timeMs,
      sleep:async ms=>{timeMs+=ms;sleeps++;f.records[0].run.status='completed';}});
    expect(d).toMatchObject({qualified:true});
    expect(sleeps).toBe(1);
  });
  it('full PR gate and base-only reuse are both downstream of specialized verifier', () => {
    const gate = parse(readFileSync('.github/workflows/ci.yml', 'utf8')).jobs['merge-qualification'];
    const selected = gate.steps.findIndex(step => step.name === 'Verify applicable exact PR DB and STT evidence');
    const evaluate = gate.steps.findIndex(step => step.name === 'Evaluate merge qualification (fail closed)');
    expect(selected).toBeGreaterThan(-1);
    expect(selected).toBeLessThan(evaluate);
    expect(gate.steps[selected].if).toContain("full_required == 'true'");
    expect(gate.steps[selected].if).not.toContain('base_only_proof');
    expect(gate.steps[selected].run).toContain('verifySpecializedQualification');
    expect(gate.steps[selected].run).toContain('process.exit(1)');
    expect(gate.steps[selected]['continue-on-error']).toBeUndefined();
    expect(gate.permissions.actions).toBe('read');
    expect(evaluate).toBeGreaterThanOrEqual(1);
  });
});

