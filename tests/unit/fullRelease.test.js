// @vitest-environment node
// `full-release`: deletion off, Edge Functions, frontend, deletion back on, under one approval and in one run.
// The two jobs' own step scripts run here side by side with the real handshake command as its own process, against a stand-in for GitHub's
// record of the run that follows what the two jobs are really doing. No network, provider, database or credential.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import yaml from 'js-yaml';
import { describe, expect, it, vi } from 'vitest';
import { awaitHandshake, LIMITS } from '../../scripts/full-release-handshake.mjs';
import { earlierUploads, ownUpload } from '../../scripts/frontend-upload-settled.mjs';
import { EDGE_JOB, FRONTEND_JOB, handshake, PROVEN_THROUGH, proofUrl, REVIEWED_ENDS, SETTLE_JOB, STEP, unsettledUploads } from '../../scripts/lib/fullRelease.mjs';
import { authorizeProductionRelease } from '../../scripts/production-release-policy.mjs';

const load = name => yaml.load(readFileSync(resolve(process.cwd(), `.github/workflows/${name}.yml`), 'utf8'));
const edge = load('deploy-supabase-migrations'), release = load('production-release');
const SHA = 'a'.repeat(40), OTHER = 'b'.repeat(40), RUN = 77, PRICE = 'c'.repeat(64);
const edgeJob = edge.jobs['deploy-edge-functions'], frontendJob = release.jobs['release-frontend'];
const evaluate = (expression, context) => runInNewContext(String(expression).replace(/^\$\{\{|\}\}$/g, '').replace(/(needs|steps)\.([\w-]+)\./g, '$1["$2"].'),
  { format: (text, value) => text.replace('{0}', value), ...context });

const step = (name, conclusion = 'success') => ({ name, status: conclusion === null ? 'in_progress' : 'completed', conclusion });
const job = (name, over = {}) => ({ name, run_id: RUN, run_attempt: 1, head_sha: SHA, status: 'in_progress', conclusion: null, runner_id: 5, steps: [], ...over });
const ended = (name, conclusion, steps = [], over = {}) => job(name, { status: 'completed', conclusion, steps, ...over });
const uploaded = [STEP.upload, STEP.served, STEP.settled].map(name => step(name));

describe('the two jobs answer each other only from this run\'s own record', () => {
  const ask = (question, jobs) => { const { state, reason } = handshake(question, jobs, { runId: RUN, sha: SHA }); return reason ?? state; };
  it('uses the names the workflows really have', () => {
    const names = jobSteps => jobSteps.map(item => item.name);
    for (const name of [STEP.build, STEP.recheck, STEP.upload, STEP.served, STEP.settled]) expect(names(frontendJob.steps).filter(item => item === name)).toHaveLength(1);
    expect(names(edgeJob.steps).filter(item => item === STEP.goAhead)).toHaveLength(1);
    expect(release.jobs[FRONTEND_JOB].name).toBeUndefined();
    const [caller, called] = EDGE_JOB.split(' / ');
    expect(release.jobs[caller].uses).toBe('./.github/workflows/deploy-supabase-migrations.yml');
    expect([release.jobs[caller].name, edge.jobs[called].name]).toEqual([undefined, undefined]);
    expect([release.jobs[SETTLE_JOB].environment.name, release.jobs[SETTLE_JOB].name]).toEqual(['production-frontend', undefined]);
  });
  const go = [step(STEP.goAhead)];
  it.each([
    ['build-ready', 'the build is still running', [job(FRONTEND_JOB, { steps: [step(STEP.build, null)] })], 'wait'],
    ['build-ready', 'the job is not listed yet', [], 'wait'],
    ['build-ready', 'the build has finished', [job(FRONTEND_JOB, { steps: [step(STEP.build)] })], 'ready'],
    ['build-ready', 'the build failed', [ended(FRONTEND_JOB, 'failure', [step(STEP.build, 'failure')])], 'frontend_job_ended'],
    ['build-ready', 'the job was skipped', [ended(FRONTEND_JOB, 'skipped')], 'frontend_job_ended'],
    ['go-ahead', 'the Edge job waits for its approval', [job(EDGE_JOB, { status: 'waiting' })], 'wait'],
    ['go-ahead', 'the Edge job is not listed yet', [job(FRONTEND_JOB)], 'wait'],
    ['go-ahead', 'the Edge job is still publishing', [job(EDGE_JOB, { steps: [step(STEP.goAhead, null)] })], 'wait'],
    ['go-ahead', 'the Edge job said go and still holds the release', [job(EDGE_JOB, { steps: go })], 'ready'],
    ['go-ahead', 'the Edge job said go and was then cancelled', [ended(EDGE_JOB, 'cancelled', go)], 'edge_job_ended'],
    ['go-ahead', 'the Edge job said go and has ended, even well', [ended(EDGE_JOB, 'success', go)], 'edge_job_ended'],
    ['go-ahead', 'the go-ahead itself failed', [job(EDGE_JOB, { steps: [step(STEP.goAhead, 'failure')] })], 'wait'],
    ['go-ahead', 'two go-aheads', [job(EDGE_JOB, { steps: [...go, ...go] })], 'wait'],
    ['go-ahead', 'an earlier Edge check failed', [ended('release-edge / validate-edge-configuration', 'failure')], 'edge_job_ended'],
    ['go-ahead', 'the whole Edge part was skipped', [ended('release-edge', 'skipped')], 'edge_job_ended'],
    ['frontend-done', 'the frontend is still uploading', [job(FRONTEND_JOB)], 'wait'],
    ['frontend-done', 'uploaded, served and finished at the provider', [ended(FRONTEND_JOB, 'success', uploaded)], 'ready'],
    ['frontend-done', 'the provider never confirmed', [ended(FRONTEND_JOB, 'success', uploaded.slice(0, 2))], 'frontend_not_verified'],
    ['frontend-done', 'the frontend failed', [ended(FRONTEND_JOB, 'failure', uploaded)], 'frontend_not_verified'],
    ['frontend-done', 'the frontend was cancelled', [ended(FRONTEND_JOB, 'cancelled', [step(STEP.upload, 'cancelled')])], 'frontend_not_verified'],
    ['frontend-done', 'the frontend is missing', [], 'frontend_job_missing'],
    ['something-else', 'an unknown question', [job(FRONTEND_JOB)], 'unknown_question'],
  ])('%s: %s', (question, _case, jobs, expected) => { expect(ask(question, jobs)).toBe(expected); });

  it.each(['build-ready', 'go-ahead', 'frontend-done'])('%s refuses another run, attempt or commit, and a doubled job', question => {
    const good = [job(FRONTEND_JOB, { steps: [step(STEP.build)] }), job(EDGE_JOB, { steps: go })];
    for (const wrong of [{ run_id: 78 }, { run_attempt: 2 }, { head_sha: OTHER }]) expect(ask(question, [good[0], { ...good[1], ...wrong }])).toBe('another_run');
    for (const copy of good) expect(ask(question, [...good, copy])).toBe('duplicate_job');
  });

  const waiting = (read, over = {}) => {
    let time = 0;
    return awaitHandshake('go-ahead', { runId: RUN, attempt: 1, sha: SHA, ...over }, { read, now: () => time, pause: async ms => { time += ms; } }).then(answer => ({ ...answer, time }));
  };
  it('waits with a limit, rides out a short read problem, and never joins a rerun', async () => {
    const pending = vi.fn(async () => ({ jobs: [job(EDGE_JOB, { status: 'waiting' })] }));
    expect(await waiting(pending)).toEqual({ state: 'stop', reason: 'timed_out', time: LIMITS['go-ahead'] });
    expect(pending.mock.calls[0][0]).toBe(`/repos/relativityE/speaksharp/actions/runs/${RUN}/attempts/1/jobs?per_page=100&page=1`);
    const ready = { jobs: [job(EDGE_JOB, { steps: go })] };
    let reads = 0;
    expect(await waiting(async () => { if (++reads < 5) throw new Error('down'); return ready; })).toMatchObject({ state: 'ready' });
    expect(await waiting(async () => { throw new Error('down'); })).toMatchObject({ state: 'stop', reason: 'unreadable' });
    const read = vi.fn(async () => ready);
    for (const over of [{ attempt: 2 }, { attempt: undefined }, { runId: 'x' }, { sha: 'main' }]) expect(await waiting(read, over)).toMatchObject({ state: 'stop' });
    expect(read).not.toHaveBeenCalled();
    // The wait for the approval ends before the job's own limit, and that before GitHub's six hours.
    const limit = evaluate(frontendJob['timeout-minutes'], { inputs: { operation: 'full-release' } });
    expect(LIMITS['go-ahead'] / 60_000).toBeLessThan(limit);
    expect(limit).toBeLessThan(360);
    expect(evaluate(frontendJob['timeout-minutes'], { inputs: { operation: 'frontend' } })).toBe(30);
  });
});

const reached = (conclusion, later = []) => [step(STEP.recheck), step(STEP.upload, conclusion), ...later];
const BASE = { id: PROVEN_THROUGH };
/**
 * GitHub's lasting history for the frontend environment, oldest first: `{ run, state, job, end }`. A job of `undefined` means its details
 * are gone; `end` is the proof it left. `over` and `wf` change the record and the run behind it.
 */
const history = (rows, { base = [BASE], fail = () => false } = {}) => async path => {
  if (fail(path)) throw new Error('private-value');
  const number = id => id - PROVEN_THROUGH - 1;
  const page = /\/deployments\?environment=production-frontend&per_page=100&page=(\d+)$/.exec(path)?.[1];
  if (page) return [...base, ...rows.map((row, index) => ({ id: PROVEN_THROUGH + index + 1, sha: SHA, task: 'deploy', ref: 'main', performed_via_github_app: { slug: 'github-actions' }, ...row.over }))].reverse().slice((page - 1) * 100, page * 100);
  const id = /\/deployments\/(\d+)\/statuses\?per_page=100$/.exec(path)?.[1];
  if (id) {
    const { run, state, link, end, proof } = rows[number(id)];
    const url = proof ?? (end ? proofUrl({ runId: run, attempt: 1, sha: SHA, end }) : '');
    return [state, 'in_progress', 'queued', 'waiting'].flat().map((name, index) => ({ state: name, environment_url: index ? '' : url, log_url: link ?? `https://github.com/relativityE/speaksharp/actions/runs/${run}/job/${id}` }));
  }
  const run = /\/actions\/runs\/(\d+)$/.exec(path)?.[1];
  const row = run ? rows.find(item => String(item.run) === run) : rows[number(/\/actions\/jobs\/(\d+)$/.exec(path)[1])];
  if (!row.job) throw new Error('read unavailable');
  return run ? { id: Number(run), path: '.github/workflows/production-release.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: SHA, ...row.wf } : { ...row.job, run_id: row.run };
};
const UPLOADED = 'dpl_Synthetic1';
const proven = { run: 1, state: 'success', end: UPLOADED };

describe('an unproven upload blocks every later release and migration', () => {
  const open = async (rows, own, options) => (await unsettledUploads(history(rows, options), own)).map(({ runId, ended: over }) => `${runId}:${over}`);
  const failed = (steps, over = {}, row = {}) => ({ run: 5, state: 'failure', job: ended(FRONTEND_JOB, 'failure', steps, over), ...row });
  const unproven = failed(reached('cancelled'));
  it.each([
    ['nothing since the reviewed starting record', [], []],
    ['the newest upload is proven', [proven], []],
    ['a proven upload whose record was later retired', [{ ...proven, state: ['inactive', 'success'] }], []],
    ['a failed job whose upload ended, by its lasting proof', [{ run: 5, state: 'failure', end: UPLOADED }], []],
    ['a failed job that uploaded nothing, by its lasting proof', [{ run: 5, state: 'failure', end: 'none' }], []],
    ['the upload was never reached', [failed([step(STEP.build, 'failure'), step(STEP.upload, 'skipped')])], []],
    ['the job ended before a runner took it', [{ run: 5, state: 'error', job: ended(FRONTEND_JOB, 'cancelled', [], { runner_id: 0 }) }], []],
    ['the upload failed and the provider confirmed its end', [failed(reached('failure', [step(STEP.settled)]))], []],
    ['a success whose proof is missing, while its steps can be read', [{ run: 5, state: 'success', job: ended(FRONTEND_JOB, 'success', reached('success', [step(STEP.served), step(STEP.settled)])) }], []],
    ['the upload failed without that confirmation', [failed(reached('failure', [step(STEP.settled, 'failure')]))], ['5:true']],
    ['uploaded and served, but the provider never confirmed', [failed(reached('success', [step(STEP.served), step(STEP.settled, 'failure')]))], ['5:true']],
    ['the upload was cancelled', [unproven], ['5:true']],
    ['the runner was lost during the upload', [failed(reached(null))], ['5:true']],
    ['the runner was lost and left no steps', [failed([])], ['5:true']],
    ['a success of a job that never asked the provider', [{ run: 5, state: 'success', job: ended(FRONTEND_JOB, 'success', reached('success', [step(STEP.served)])) }], ['5:true']],
    ['a success without a proof, its details gone', [{ run: 5, state: 'success' }], ['5:null']],
    ['a failed job whose details are gone', [{ run: 5, state: 'failure' }], ['5:null']],
    ['a record that never ended and whose details are gone', [{ run: 5, state: 'in_progress' }], ['5:null']],
    ['a record that names no job', [{ run: 5, state: 'failure', link: '' }], ['null:null']],
    ['a record that points somewhere else', [{ run: 5, state: 'failure', link: 'https://github.com/other/repo/actions/runs/5/job/2' }], ['null:null']],
    ['a proof of another run', [{ run: 5, state: 'success', proof: proofUrl({ runId: 6, attempt: 1, sha: SHA, end: UPLOADED }) }], ['5:null']],
    ['a proof of another commit', [{ run: 5, state: 'success', proof: proofUrl({ runId: 5, attempt: 1, sha: OTHER, end: UPLOADED }) }], ['5:null']],
    ['a proof that only looks like one', [{ run: 5, state: 'success', proof: `https://evil.example/?u=${proofUrl({ runId: 5, attempt: 1, sha: SHA, end: UPLOADED })}` }], ['5:null']],
    ['a recovery\'s words on a job that failed', [{ run: 5, state: 'failure', end: 'all' }], ['5:null']],
    ['a job of another commit answers', [failed([step(STEP.upload, 'skipped')], { head_sha: OTHER })], ['5:null']],
    ['another workflow answers', [failed([step(STEP.upload, 'skipped')], {}, { wf: { path: '.github/workflows/ci.yml' } })], ['5:null']],
    ['a run nobody started by hand answers', [failed([step(STEP.upload, 'skipped')], {}, { wf: { event: 'push' } })], ['5:null']],
    ['a run of another branch answers', [failed([step(STEP.upload, 'skipped')], {}, { wf: { head_branch: 'x' } })], ['5:null']],
    ['another run is uploading now', [{ run: 5, state: 'in_progress', job: job(FRONTEND_JOB, { steps: [step(STEP.recheck), step(STEP.upload, null)] }) }], ['5:false']],
    ['another run has begun its last check', [{ run: 5, state: 'in_progress', job: job(FRONTEND_JOB, { steps: [step(STEP.recheck, null)] }) }], ['5:false']],
    ['another run is only building or waiting for its go-ahead', [{ run: 5, state: 'in_progress', job: job(FRONTEND_JOB, { steps: [step(STEP.build)] }) }], []],
    ['another run is queued', [{ run: 5, state: 'queued', job: job(FRONTEND_JOB, { status: 'queued', runner_id: null }) }], []],
    ['a later job that uploaded nothing clears nothing', [unproven, { run: 6, state: 'failure', end: 'none' }], ['5:true']],
    ['a recovery that failed proves nothing', [unproven, { run: 6, state: 'failure', job: ended(SETTLE_JOB, 'failure') }], ['5:true']],
    ['a recovery that passed', [unproven, { run: 6, state: 'success', end: 'all' }], []],
    ['every unproven upload counts, not only the newest', [unproven, { ...unproven, run: 6 }, { run: 7, state: 'failure', end: 'none' }], ['6:true', '5:true']],
  ])('%s', async (_case, rows, expected) => { expect(await open(rows)).toEqual(expected); });

  it('leaves only the asking job itself out: same run and same attempt', async () => {
    const rows = [proven, { run: 77, state: 'in_progress', job: job(FRONTEND_JOB, { steps: [step(STEP.recheck, null)] }) }];
    expect(await open(rows, { runId: '77', attempt: '1' })).toEqual([]);
    for (const own of [{ runId: '77', attempt: '2' }, { runId: '78', attempt: '1' }, {}, undefined]) expect(await open(rows, own)).toEqual(['77:false']);
  });

  it('a reviewed exception clears the one upload it names, and only with its run and the provider\'s evidence', async () => {
    const rows = [unproven, { ...unproven, run: 6 }], first = PROVEN_THROUGH + 1;
    const left = async reviewed => (await unsettledUploads(history(rows), {}, reviewed)).map(({ runId }) => runId);
    expect(await left({ [first + 1]: { runId: '6', evidence: 'x' } })).toEqual(['5']);
    expect(await left({ [first]: { runId: '5', evidence: 'x' } })).toEqual(['6']);
    for (const entry of [{ runId: '5' }, { evidence: 'x' }, { runId: '6', evidence: 'x' }, true]) expect(await left({ [first]: entry })).toEqual(['6', '5']);
    // None exists today, and the starting record never moves: changing either is a reviewed decision about a named upload.
    expect([REVIEWED_ENDS, PROVEN_THROUGH]).toEqual([{}, 8996029974]);
  });

  it('reads every page, and refuses a history that is foreign, unordered, incomplete or lost its starting record', async () => {
    const idle = Array.from({ length: 150 }, (_row, index) => ({ run: index + 100, state: 'failure', end: 'none' }));
    expect(await open([unproven, ...idle])).toEqual(['5:true']);
    const older = { id: PROVEN_THROUGH - 1 };
    for (const [rows, options] of [
      [[], { base: [] }], [[unproven], { base: [] }], [[], { base: [older] }], [idle, { base: [] }],
      [[{ ...unproven, over: { performed_via_github_app: null } }]], [[{ ...unproven, over: { performed_via_github_app: { slug: 'other' } } }]],
      [[{ ...unproven, over: { ref: 'x' } }]], [[{ ...unproven, over: { task: 'x' } }]], [[unproven, { ...unproven, over: { id: PROVEN_THROUGH + 1 } }]],
      [[{ ...unproven, state: Array(100).fill('failure') }]],
    ]) await expect(unsettledUploads(history(rows, options))).rejects.toThrow();
  });

  const intent = { deployProduction: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main', repository: 'relativityE/speaksharp', expectedSha: SHA, resolvedSha: SHA, runId: '9', runAttempt: '1' };
  it('the one release check every production change already makes refuses on it, and on a missing or unreadable history, before it reads main', async () => {
    const read = vi.fn(history([unproven]));
    expect(await authorizeProductionRelease(intent, read)).toEqual({ allowed: false, state: 'HOLD', reason: 'earlier_frontend_upload_unsettled' });
    for (const broken of [history([], { base: [] }), history([proven], { fail: path => path.includes('/deployments?') }), history([proven], { fail: path => path.includes('/statuses') }), async () => ({})]) {
      expect(await authorizeProductionRelease(intent, broken)).toEqual({ allowed: false, state: 'HOLD', reason: 'earlier_releases_unreadable' });
    }
    expect(read.mock.calls.some(([path]) => path.includes('/git/ref/'))).toBe(false);
  });

  it('every job that changes production makes that check; the emergency switch-off alone does not', () => {
    const workflows = { release, edge, exact: load('apply-exact-allowlisted-migration') };
    const without = Object.entries(workflows).flatMap(([file, { jobs }]) => Object.entries(jobs).filter(([, item]) => ['production-db', 'production-frontend'].includes(item.environment?.name ?? item.environment)
      && !JSON.stringify(item.steps).includes('production-release-policy.mjs authorize') && !JSON.stringify(item.steps).includes('account-completion-activation.mjs enable')).map(([name]) => `${file}:${name}`));
    // Read-only checks, a test-account proof and the read-only recovery change nothing in production.
    expect(without.sort()).toEqual(['edge:verify-t2-database-prerequisites', 'exact:postflight-only', 'exact:three-session-retention-proof', 'release:disable-account-deletion', 'release:settle-frontend-upload']);
    // Each of them, and the one other caller of the shared workflow, can read that history; none can write it.
    for (const file of [release, edge, workflows.exact, load('deploy-supabase-edge-release')]) expect(file.permissions).toEqual({ contents: 'read', actions: 'read', deployments: 'read' });
  });
});

describe('only the provider\'s final answer for an exact upload settles it', () => {
  const meta = { releaseRun: '77', releaseAttempt: '1' }, uid = 'dpl_Synthetic1', env = { VERCEL_ACCESS_TOKEN: 'synthetic', VERCEL_ORG_ID: 'team', VERCEL_PROJECT_ID: 'project', GITHUB_RUN_ID: '77', GITHUB_RUN_ATTEMPT: '1' };
  const ready = { id: uid, uid, meta, target: 'production', readyState: 'READY', readySubstate: 'PROMOTED', aliasAssigned: true, aliasError: null };
  /** Answers like the provider: its list filters by run, one deployment is read by id, and the rest is checked here. */
  const provider = (deployments, { status = 200, found } = {}) => vi.fn(async url => {
    const { pathname } = new URL(url);
    if (pathname !== '/v7/deployments') return new Response(JSON.stringify(found ?? deployments.find(item => pathname.endsWith(`/${item.uid}`))), { status });
    return new Response(JSON.stringify({ deployments, pagination: { next: null } }), { status });
  });
  const pause = async () => {};
  it.each([
    ['ready with its addresses assigned', {}, 'finished'],
    ['ready, from a provider that gives no substate', { readySubstate: undefined }, 'finished'],
    ['refused', { readyState: 'ERROR', aliasAssigned: false }, 'finished'],
    ['cancelled', { readyState: 'CANCELED', aliasAssigned: false }, 'finished'],
    ['still building', { readyState: 'BUILDING', aliasAssigned: false }, 'unfinished'],
    ['ready but not yet assigned', { aliasAssigned: false }, 'unfinished'],
    ['ready but assigning failed', { aliasError: { code: 'x', message: 'y' } }, 'unfinished'],
    ['ready but staged', { readySubstate: 'STAGED' }, 'unfinished'],
    ['ready but rolling', { readySubstate: 'ROLLING' }, 'unfinished'],
    ['an unknown state', { readyState: 'NEW' }, 'unfinished'],
    ['not a production deployment', { target: null }, 'mismatch'],
    ['another attempt of this run', { meta: { ...meta, releaseAttempt: '2' } }, 'missing'],
    ['another run\'s deployment', { meta: { ...meta, releaseRun: '76' } }, 'missing'],
  ])('the release\'s own upload: %s', async (_case, over, expected) => { expect(await ownUpload(env, { fetcher: provider([{ ...ready, ...over }]), pause })).toEqual(expected === 'finished' ? { state: expected, end: uid } : { state: expected }); });

  it('the release\'s own upload: asks for this run only, waits a bounded time and never counts silence as finished', async () => {
    const fetcher = provider([ready]);
    expect((await ownUpload(env, { fetcher, pause })).state).toBe('finished');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['https://api.vercel.com/v7/deployments?teamId=team&projectId=project&meta-releaseRun=77&limit=100', `https://api.vercel.com/v13/deployments/${uid}?teamId=team`]);
    const waits = vi.fn(pause);
    expect((await ownUpload(env, { fetcher: provider([]), pause: waits })).state).toBe('missing');
    expect(waits).toHaveBeenCalledTimes(11);
    expect((await ownUpload(env, { fetcher: provider([ready, { ...ready, uid: 'dpl_Synthetic2', id: 'dpl_Synthetic2' }]), pause })).state).toBe('duplicate');
    expect((await ownUpload(env, { fetcher: provider([ready], { found: { ...ready, id: 'dpl_Other' } }), pause })).state).toBe('mismatch');
    expect((await ownUpload(env, { fetcher: provider([ready], { status: 500 }), pause })).state).toBe('unreadable');
    expect((await ownUpload({ ...env, VERCEL_ACCESS_TOKEN: '' }, { fetcher, pause })).state).toBe('configuration_missing');
  });

  const lost = { run: 77, state: 'failure', job: ended(FRONTEND_JOB, 'cancelled', reached('cancelled')) };
  const second = { ...ready, uid: 'dpl_Synthetic2', id: 'dpl_Synthetic2' };
  it.each([
    ['nothing is unproven', [proven], provider([]), 'finished'],
    ['the lost upload finished', [lost], provider([ready]), 'finished'],
    ['its job details are gone, and it finished', [{ ...lost, job: undefined }], provider([ready]), 'finished'],
    ['a rerun lost a second upload, and both finished', [lost, lost], provider([ready, second]), 'finished'],
    ['the lost upload is still running at the provider', [lost], provider([{ ...ready, readyState: 'BUILDING' }]), 'unfinished'],
    ['one of two is not finished', [lost], provider([ready, { ...second, aliasAssigned: false }]), 'unfinished'],
    ['that job is still running', [{ run: 77, state: 'in_progress', job: job(FRONTEND_JOB, { steps: [step(STEP.recheck, null)] }) }], provider([ready]), 'still_running'],
    ['a record that names no run', [{ ...lost, link: '' }], provider([ready]), 'unidentified'],
    ['the provider does not list it', [lost], provider([]), 'missing'],
    ['the provider lists one of two', [lost, lost], provider([ready]), 'missing'],
    ['another run\'s upload does not answer for it', [lost], provider([{ ...ready, meta: { ...meta, releaseRun: '76' } }]), 'missing'],
    ['the provider cannot be read', [lost], provider([], { status: 403 }), 'unreadable'],
  ])('recovery: %s', async (_case, rows, fetcher, state) => {
    expect(await earlierUploads(env, { read: history(rows), fetcher })).toEqual(state === 'finished' ? { state, end: 'all' } : { state });
  });

  it('the upload carries that identity, and the question is asked after a failed or cancelled upload too', () => {
    const named = name => frontendJob.steps.find(item => item.name === name);
    expect(named(STEP.upload).run).toContain('--meta "releaseRun=$GITHUB_RUN_ID" --meta "releaseAttempt=$GITHUB_RUN_ATTEMPT"');
    const asks = outcome => evaluate(named(STEP.settled).if, { always: () => true, steps: { upload: { outcome } } });
    expect(['success', 'failure', 'cancelled', 'skipped', ''].map(asks)).toEqual([true, true, true, false, false]);
    expect(frontendJob.steps.some(item => item['continue-on-error'])).toBe(false);

  });
  it('each job leaves the proof the check reads: the finished upload, that nothing was uploaded, or nothing at all', () => {
    const url = (workflowJob, steps) => evaluate(workflowJob.environment.url, { steps });
    const outcomes = (settled, none) => ({ settled: { outputs: settled ? { proof: settled } : {} }, no_upload: { outputs: none ? { proof: none } : {} } });
    expect([url(frontendJob, outcomes('A', undefined)), url(frontendJob, outcomes(undefined, 'B')), url(release.jobs[SETTLE_JOB], outcomes('C'))]).toEqual(['A', 'B', 'C']);
    expect(url(frontendJob, outcomes()) || '').toBe('');
    expect(release.jobs[SETTLE_JOB].steps.at(-1).id).toBe('settled');
    const none = frontendJob.steps.find(item => item.id === 'no_upload');
    expect(['success', 'failure', 'cancelled', 'skipped', ''].map(outcome => evaluate(none.if, { always: () => true, steps: { upload: { outcome } } }))).toEqual([false, false, false, true, false]);
    const folder = mkdtempSync(join(tmpdir(), 'proof-')), output = join(folder, 'output');
    spawnSync('bash', ['-ec', none.run], { env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_RUN_ID: '5', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: SHA } });
    const written = readFileSync(output, 'utf8');
    rmSync(folder, { recursive: true });
    expect(written).toBe(`proof=${proofUrl({ runId: 5, attempt: 1, sha: SHA, end: 'none' })}\n`);
  });
  it('as its own process, it passes only on "finished" and never by doing nothing', () => {
    for (const args of [[], ['own'], ['earlier'], ['other'], ['own', 'x']]) {
      const { status, stdout } = spawnSync(process.execPath, ['scripts/frontend-upload-settled.mjs', ...args], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 20_000 });
      expect({ status, said: JSON.parse(stdout.split('\n')[0]).upload }).toEqual({ status: 1, said: ['own', 'earlier'].includes(args.join()) ? 'configuration_missing' : 'arguments_invalid' });
    }
  });
});

// ---- Both jobs, side by side ----
const PRELOAD = `import { readFileSync } from 'node:fs';
const wait = globalThis.setTimeout;
globalThis.setTimeout = (done, ms, ...rest) => wait(done, Math.min(ms, 15), ...rest);
globalThis.fetch = async url => {
  if (!/^https:\\/\\/api\\.github\\.com\\/repos\\/relativityE\\/speaksharp\\/actions\\/runs\\/77\\/attempts\\/1\\/jobs\\?/.test(url)) throw new Error('unexpected request');
  return new Response(JSON.stringify({ jobs: JSON.parse(readFileSync(process.env.RECORD, 'utf8')) }));
};`;
const NODE_STAND_IN = `#!/bin/bash
echo "$JOB: \${*#scripts/}" >> "$LOG"
[[ -n "$FAIL" && "$JOB: \${*#scripts/}" == "$FAIL"* ]] && exit 1
case "$1" in *full-release-handshake.mjs) exec "$REAL_NODE" --import "$PRELOAD" "$@" ;; esac
exit 0
`;
const inputs = { full_release: true, switch_deletion_off: true, operation: 'full-release' };

/** Runs both jobs at once. `fail` names one command to fail; `cancelEdgeAfter` ends the Edge job right after that step. The scripts folder is a link. */
async function runBoth({ fail = '', cancelEdgeAfter = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'full-release-'));
  try {
    const files = { node: NODE_STAND_IN, npx: '#!/bin/bash\necho "$JOB: npx $3" >> "$LOG"\n[ "$JOB: npx $3" = "$FAIL" ] && exit 1\nexit 0\n',
      bash: '#!/bin/bash\ncase "$1" in *pooler-connection.sh) echo "PGHOST=synthetic" > "$2" ;; esac\nexit 0\n', sudo: '#!/bin/bash\nexit 0\n', sleep: '#!/bin/bash\nexit 0\n' };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, { mode: 0o755 });
    for (const [name, text] of [['log', ''], ['summary', ''], ['preload.mjs', PRELOAD]]) writeFileSync(join(dir, name), text);
    const record = { edge: job(EDGE_JOB, { status: 'waiting' }), frontend: job(FRONTEND_JOB) };
    const save = () => { writeFileSync(join(dir, 'record.tmp'), JSON.stringify(Object.values(record))); renameSync(join(dir, 'record.tmp'), join(dir, 'record')); };
    save();
    const runJob = async (key, steps) => {
      const mine = record[key], outcomes = {}; let ok = true;
      mine.status = 'in_progress'; save();
      for (const item of steps.filter(({ run, name }) => run && !/^(Capture|Reconcile) /.test(name))) {
        const context = { inputs, needs: { 'invalidate-account-closure-authority': { result: 'skipped' } }, always: () => true, steps: new Proxy({}, { get: (_target, id) => ({ outcome: outcomes[id] ?? '' }) }) };
        const starts = mine.status === 'in_progress' && (item.if === undefined || evaluate(item.if, context)) && (ok || /always\(\)/.test(item.if ?? ''));
        const entry = { name: item.name, status: starts ? 'in_progress' : 'completed', conclusion: starts ? null : 'skipped' };
        mine.steps.push(entry); save();
        if (starts) {
          const env = Object.fromEntries(Object.entries(item.env ?? {}).filter(([, value]) => /^\$\{\{ .*(steps\.|inputs\.full_release)/.test(value)).map(([name, value]) => [name, String(evaluate(value, context))]));
          const status = await new Promise(done => spawn('/bin/bash', ['-e', '-c', item.run], { stdio: 'ignore', cwd: dir, env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, NODE_OPTIONS: '', JOB: key, LOG: join(dir, 'log'), FAIL: fail,
            REAL_NODE: process.execPath, PRELOAD: join(dir, 'preload.mjs'), RECORD: join(dir, 'record'), RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_RUN_ID: String(RUN), GITHUB_RUN_ATTEMPT: '1', GH_TOKEN: 'synthetic',
            EXPECTED_HEAD_SHA: SHA, EXPECTED_RELEASE_SHA: SHA, SUPABASE_PROJECT_ID: 'synthetic', SUPABASE_DB_PASSWORD: 'synthetic', SUPABASE_ACCESS_TOKEN: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic',
            VERCEL_ACCESS_TOKEN: 'synthetic', VERCEL_ORG_ID: 'synthetic', VERCEL_PROJECT_ID: 'synthetic', ...env } }).on('close', done));
          Object.assign(entry, { status: 'completed', conclusion: status === 0 ? 'success' : 'failure' });
          ok &&= status === 0;
          if (key === 'edge' && item.name === cancelEdgeAfter) { Object.assign(mine, { status: 'completed', conclusion: 'cancelled' }); save(); return; }
        }
        if (item.id) outcomes[item.id] = entry.conclusion;
        save();
      }
      Object.assign(mine, { status: 'completed', conclusion: ok ? 'success' : 'failure' }); save();
    };
    // `setup-environment` needs the repository's scripts at their own paths.
    spawnSync('ln', ['-s', resolve(process.cwd(), 'scripts'), join(dir, 'scripts')]);
    await Promise.all([runJob('edge', edgeJob.steps), runJob('frontend', frontendJob.steps)]);
    const log = readFileSync(join(dir, 'log'), 'utf8').trim().split('\n').map(line => line.replace(/(publish-edge-functions\.mjs).*/, '$1'));
    return { log, edge: record.edge.conclusion, frontend: record.frontend.conclusion, report: readFileSync(join(dir, 'summary'), 'utf8').trim().split('\n').at(-1) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const OFF = 'edge: account-completion-activation.mjs disable', ON = 'edge: account-completion-activation.mjs enable', PUBLISH = 'edge: publish-edge-functions.mjs';
const UPLOAD = 'frontend: npx deploy', BUILD = 'frontend: npx build', SETTLED = 'frontend: frontend-upload-settled.mjs own', SERVED = 'frontend: production-release-policy.mjs served';
const ORDER = [BUILD, 'edge: t2-migration-postflight.mjs verify before-deletion-off', OFF, 'edge: t2-migration-postflight.mjs verify edge-release', 'edge: account-closure-invalidate.mjs', PUBLISH, UPLOAD, SERVED, SETTLED, 'edge: production-release-policy.mjs served', ON];

describe('both jobs of a full release, side by side', () => {
  it('does everything once, in order: build, off, Edge Functions, frontend, on', async () => {
    const { log, report, ...results } = await runBoth();
    expect(results).toEqual({ edge: 'success', frontend: 'success' });
    expect(log.filter(line => ORDER.includes(line))).toEqual(ORDER);
    // Main is read again right before the upload, and by the Edge job right before its go-ahead.
    expect(log[log.indexOf(UPLOAD) - 1]).toBe('frontend: production-release-policy.mjs authorize');
    expect(report).toBe('Account deletion was switched off and read back as off. Deletion authority was revoked, then the publish step succeeded. The version checks decide the release. The frontend was released and read back. Account deletion was switched back on and confirmed.');
  }, 30_000);

  it.each(ORDER.map((command, index) => [command, index]))('when "%s" fails, nothing after it happens and deletion is never switched back on', async (command, index) => {
    const { log, edge: edgeResult, report } = await runBoth({ fail: command });
    expect(edgeResult).toBe('failure');
    const done = log.filter(line => ORDER.includes(line));
    // A failed upload or read-back still asks the provider how that upload ended.
    const expected = [UPLOAD, SERVED].includes(command) ? [...ORDER.slice(0, index + 1), SETTLED] : ORDER.slice(0, index + 1);
    expect([...new Set(done)]).toEqual(expected);
    expect(report).toMatch(index <= 1 ? /^Stopped before any change/ : index === 2 ? /its state is unknown/ : command === ON ? /Switching account deletion on was NOT confirmed/ : /stays off|Nothing was retried or switched back on/);
  }, 30_000);

  it('a go-ahead stops counting the moment the Edge job ends: no upload', async () => {
    const { log, frontend } = await runBoth({ cancelEdgeAfter: STEP.goAhead });
    expect(frontend).toBe('failure');
    expect(log).not.toContain(UPLOAD);
    expect(log).not.toContain(ON);
  }, 30_000);
});

describe('the operation is explicit, exact and adds no credential to a job', () => {
  const needs = new Proxy({}, { get: () => ({ result: 'success', outputs: { allowed: 'true' } }) });
  const starts = operation => Object.entries(release.jobs).filter(([name, item]) => !['production-policy', 'validate-release'].includes(name)
    && evaluate(item.if, { inputs: { deploy_production: true, operation, authorize_coaching_drain_invalidation: false }, needs, github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main', run_attempt: 1 } })).map(([name]) => name);
  it('starts exactly the Edge release and the frontend release, and no other operation starts both', () => {
    expect(starts('full-release').sort()).toEqual(['release-edge', 'release-frontend', 'verify-frontend-release-environment']);
    expect(starts('frontend').sort()).toEqual(['release-frontend', 'verify-frontend-release-environment']);
    expect(starts('settle-frontend-upload').sort()).toEqual(['settle-frontend-upload', 'validate-frontend-upload-settlement']);
    const passes = operation => Object.fromEntries(['switch_deletion_off', 'full_release', 'approved_price_sha256'].map(key => [key, evaluate(release.jobs['release-edge'].with[key], { inputs: { operation, approved_price_sha256: PRICE } })]));
    expect(passes('full-release')).toEqual({ switch_deletion_off: true, full_release: true, approved_price_sha256: PRICE });
    expect(passes('edge-functions-deletion-off')).toEqual({ switch_deletion_off: true, full_release: false, approved_price_sha256: '' });
    expect(passes('edge-functions')).toEqual({ switch_deletion_off: false, full_release: false, approved_price_sha256: '' });
    expect(edge.on.workflow_dispatch.inputs.full_release).toBeUndefined();
  });

  it('a plain frontend release keeps the shared lock; in a full release the Edge job of the same run holds it', () => {
    const group = operation => evaluate(frontendJob.concurrency.group, { inputs: { operation }, github: { run_id: RUN } });
    expect(group('frontend')).toBe('production-database-migrations');
    expect(group('full-release')).toBe('full-release-frontend-77');
    expect([frontendJob.concurrency['cancel-in-progress'], release.concurrency['cancel-in-progress']]).toEqual([false, false]);
    expect(edge.concurrency.group).toBe('production-database-migrations');
  });

  const shell = (script, env, files = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'full-release-shell-'));
    try {
      for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, { mode: 0o755 });
      return spawnSync('/bin/bash', ['-c', script], { env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: join(dir, 'output'), ...env } }).status;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  it('needs its own confirmation and the approved price', () => {
    const script = release.jobs['validate-release'].steps[0].run;
    const status = (over = {}) => shell(script, { OPERATION: 'full-release', EXPECTED_HEAD_SHA: SHA, CONFIRM: `RELEASE full-release AT ${SHA}`, APPROVED_PRICE_SHA256: PRICE, AUTHORIZE_COACHING_DRAIN: 'false', ...over });
    expect(status()).toBe(0);
    for (const over of [{ APPROVED_PRICE_SHA256: '' }, { APPROVED_PRICE_SHA256: 'price_x' }, { CONFIRM: `RELEASE frontend AT ${SHA}` }, { CONFIRM: `RELEASE full-release AT ${OTHER}` }]) expect(status(over)).not.toBe(0);
    const resolveStep = edge.jobs['validate-edge-configuration'].steps.find(({ id }) => id === 'resolve').run;
    const resolved = over => shell(resolveStep, { EVENT_NAME: 'workflow_dispatch', OPERATION: 'edge-functions', CONFIRM_INPUT: '', CALLED_DEPLOY_EDGE: 'true', SWITCH_DELETION_OFF: 'true', FULL_RELEASE: 'true', APPROVED_PRICE_SHA256: PRICE, ...over });
    expect(resolved({})).toBe(0);
    for (const over of [{ SWITCH_DELETION_OFF: 'false' }, { APPROVED_PRICE_SHA256: '' }, { OPERATION: 'migrations', CONFIRM_INPUT: 'DEPLOY' }, { FULL_RELEASE: 'yes' }]) expect(resolved(over)).not.toBe(0);
  });

  it('the recovery is confirmed for the exact main head, main-only, and can change nothing', () => {
    const script = release.jobs['validate-frontend-upload-settlement'].steps[0].run;
    const status = (over = {}, branches = [{ name: 'main', type: 'branch' }]) => shell(script, { OPERATION: SETTLE_JOB, EXPECTED_HEAD_SHA: SHA, CURRENT_SHA: SHA, REPOSITORY: 'o/r', GH_TOKEN: 'x', CONFIRM: `RELEASE ${SETTLE_JOB} AT ${SHA}`, ...over },
      { gh: `#!/bin/bash\ncase "$*" in\n*deployment-branch-policies) echo '${JSON.stringify([{ branch_policies: branches }])}' ;;\n*environments/production-frontend) echo '{"deployment_branch_policy":{"custom_branch_policies":true}}' ;;\n*) exit 1 ;;\nesac\n` });
    expect(status()).toBe(0);
    for (const over of [{ CONFIRM: '' }, { CONFIRM: `RELEASE frontend AT ${SHA}` }, { CURRENT_SHA: OTHER }]) expect(status(over)).not.toBe(0);
    for (const branches of [[], [{ name: 'main', type: 'tag' }], [{ name: 'main', type: 'branch' }, { name: 'x', type: 'branch' }]]) expect(status({}, branches)).not.toBe(0);
    const settle = release.jobs[SETTLE_JOB];
    expect(settle.steps.filter(item => item.run).map(item => item.run)).toEqual(['node scripts/frontend-upload-settled.mjs earlier']);
    expect(JSON.stringify(settle)).not.toMatch(/SUPABASE|continue-on-error/);
    // It may not wait for the check that keeps refusing until this has passed.
    expect(evaluate(release.jobs['production-policy'].if, { inputs: { deploy_production: true, operation: SETTLE_JOB }, github: { event_name: 'workflow_dispatch', ref: 'refs/heads/main' } })).toBe(false);
  });

  it('keeps each provider\'s credentials in its own job', () => {
    expect([edgeJob.environment, frontendJob.environment.name]).toEqual(['production-db', 'production-frontend']);
    expect(JSON.stringify(edgeJob)).not.toContain('VERCEL');
    expect(JSON.stringify(frontendJob)).not.toContain('SUPABASE');
    for (const item of [edgeJob, frontendJob]) expect(item.permissions).toBeUndefined();
  });
});
