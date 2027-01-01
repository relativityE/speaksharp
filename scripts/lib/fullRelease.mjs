// The one-approval release (`full-release` in production-release.yml) is two jobs of ONE run: the reviewed Edge job and the frontend
// job. Neither takes the other's word: each reads GitHub's own record of that run. This file holds what that record must say, and when
// an earlier frontend upload still blocks every later release or migration.
const REPOSITORY = '/repos/relativityE/speaksharp';
export const FRONTEND_JOB = 'release-frontend';
export const EDGE_JOB = 'release-edge / deploy-edge-functions';
/** Step names as they appear in the workflows; tests hold the two equal. */
export const STEP = Object.freeze({
  build: 'Prepare the exact production build (no upload)',
  goAhead: 'Let the frontend release go ahead',
  recheck: 'Recheck exact green main immediately before upload',
  upload: 'Upload one prebuilt production release',
  served: 'Verify the canonical served identity',
  settled: 'Confirm the provider finished this exact upload',
});

const stop = reason => ({ state: 'stop', reason });
const WAIT = Object.freeze({ state: 'wait' }), READY = Object.freeze({ state: 'ready' });
const passed = (job, name) => {
  const steps = (job.steps ?? []).filter(step => step.name === name);
  return steps.length === 1 && steps[0].status === 'completed' && steps[0].conclusion === 'success';
};

/** What this run's own record says about one question: `ready`, `wait` or `stop`. Anything unexpected stops. */
export function handshake(question, jobs, { runId, sha }) {
  if (jobs.some(job => String(job.run_id) !== String(runId) || job.run_attempt !== 1 || job.head_sha !== sha)) return stop('another_run');
  const named = name => jobs.filter(job => job.name === name);
  const [frontend, secondFrontend] = named(FRONTEND_JOB), [edge, secondEdge] = named(EDGE_JOB);
  if (secondFrontend || secondEdge) return stop('duplicate_job');
  if (question === 'build-ready') {
    if (!frontend) return WAIT;
    if (frontend.status === 'completed') return stop('frontend_job_ended');
    return passed(frontend, STEP.build) ? READY : WAIT;
  }
  if (question === 'go-ahead') {
    // The Edge job holds the release. Once it has ended, for any reason, its earlier go-ahead no longer counts.
    if (jobs.some(job => /^release-edge(?: \/ |$)/.test(job.name) && job.status === 'completed' && (job === edge || job.conclusion !== 'success'))) return stop('edge_job_ended');
    return edge?.status === 'in_progress' && passed(edge, STEP.goAhead) ? READY : WAIT;
  }
  if (question === 'frontend-done') {
    if (!frontend) return stop('frontend_job_missing');
    if (frontend.status !== 'completed') return WAIT;
    return frontend.conclusion === 'success' && [STEP.upload, STEP.served, STEP.settled].every(name => passed(frontend, name)) ? READY : stop('frontend_not_verified');
  }
  return stop('unknown_question');
}

export async function readRunJobs(read, runId, query = '') {
  const jobs = [];
  for (let page = 1; page <= 5; page++) {
    const result = await read(`${REPOSITORY}/actions/runs/${runId}${query}per_page=100&page=${page}`);
    if (!Array.isArray(result?.jobs)) throw new Error('missing jobs');
    jobs.push(...result.jobs);
    if (result.jobs.length < 100) return jobs;
  }
  throw new Error('incomplete pagination');
}

export const SETTLE_JOB = 'settle-frontend-upload';

/**
 * The newest `production-frontend` record from before uploads carried a proof. That release read its own version back from production and
 * every record before it had ended. It never moves.
 */
export const PROVEN_THROUGH = 8996029974;
/**
 * The only way past an upload the provider does not list: a reviewed change that names that ONE deployment record here, with its run and
 * the provider's own evidence, e.g. `{ 9000000001: { runId: '53000000001', evidence: 'what the provider confirmed, and when' } }`. It
 * clears that record alone; any other unproven one still blocks. No workflow input can do this.
 */
export const REVIEWED_ENDS = Object.freeze({});

/**
 * How one frontend job's upload ended, kept in GitHub's lasting record as that job's environment link: the exact run, attempt and commit,
 * then the provider's deployment, `none` (nothing was uploaded) or `all` (settle-frontend-upload confirmed every earlier one).
 */
export const proofUrl = ({ runId, attempt, sha, end }) => `https://speaksharp-public.vercel.app/?releaseProof=${runId}-${attempt}-${sha}-${end}`;
const PROOF = /^https:\/\/speaksharp-public\.vercel\.app\/\?releaseProof=([1-9]\d*)-[1-9]\d*-([0-9a-f]{40})-(none|all|dpl_[A-Za-z0-9]+)$/;
const LINK = /^https:\/\/github\.com\/relativityE\/speaksharp\/actions\/runs\/([1-9]\d*)\/job\/([1-9]\d*)$/;

/** Whether this frontend job may have given the provider an upload whose end nobody has proven. */
function unsettledUpload(job) {
  const step = name => (job.steps ?? []).find(item => item.name === name);
  if (job.status === 'completed') {
    if (job.conclusion === 'skipped' || passed(job, STEP.settled)) return false;
    // Never picked up by a runner, or stopped before the upload. A lost runner shows neither, so its upload stays unsettled.
    if (!job.runner_id && !(job.steps ?? []).length) return false;
    return step(STEP.upload)?.conclusion !== 'skipped';
  }
  // Nothing stops the upload once the last check before it has begun.
  return job.status === 'in_progress' && !['queued', 'pending', undefined].includes(step(STEP.recheck)?.status);
}

/** The job behind a record, only if GitHub still holds it and it is this workflow's own deliberate run on main. */
async function jobBehind(read, runId, jobId, sha) {
  if (!jobId) return null;
  const [run, job] = await Promise.all([read(`${REPOSITORY}/actions/runs/${runId}`), read(`${REPOSITORY}/actions/jobs/${jobId}`)]).catch(() => [null, null]);
  const own = run?.path === '.github/workflows/production-release.yml' && run.event === 'workflow_dispatch' && run.head_branch === 'main' && String(run.id) === runId;
  return own && String(job.run_id) === runId && job.head_sha === sha && run.head_sha === sha ? job : null;
}

/**
 * Every frontend upload whose end is unproven, newest first. GitHub's locks end with the job that held them, but a cancelled upload may
 * still finish at the provider and replace a later one.
 *
 * GitHub itself writes a deployment record for each job of the `production-frontend` environment before that job starts, naming its
 * commit, run and job, and keeps it after the run's own details are gone (about two days). So that history is the durable record:
 *   - a record with a proof of its own run and commit has ended, and a job's own steps show the same while GitHub keeps them;
 *   - a release uploads, and a recovery passes, only with nothing unproven before it. So the newest proven upload or recovery also
 *     covers everything older, back to PROVEN_THROUGH;
 *   - a record named in REVIEWED_ENDS was judged by itself, and clears nothing else.
 * Time passing, the version production serves, or an upload the provider does not list proves nothing. A missing, foreign, incomplete or
 * unreadable history throws.
 */
export async function unsettledUploads(read, own = {}, reviewed = REVIEWED_ENDS) {
  const open = [];
  let last = Infinity;
  for (let page = 1; page <= 10; page++) {
    const records = await read(`${REPOSITORY}/deployments?environment=production-frontend&per_page=100&page=${page}`);
    if (!Array.isArray(records)) throw new Error('missing records');
    for (const record of records) {
      if (!Number.isSafeInteger(record.id) || record.id >= last) throw new Error('unordered records');
      last = record.id;
      if (record.id === PROVEN_THROUGH) return open;
      if (record.id < PROVEN_THROUGH) throw new Error('missing baseline');
      // Only GitHub's own job runner writes these. Nothing else may add to this history.
      if (record.performed_via_github_app?.slug !== 'github-actions' || record.task !== 'deploy' || record.ref !== 'main') throw new Error('foreign record');
      const statuses = await read(`${REPOSITORY}/deployments/${record.id}/statuses?per_page=100`);
      if (!Array.isArray(statuses) || statuses.length >= 100) throw new Error('incomplete statuses');
      const [runId, jobId] = LINK.exec(statuses[0]?.log_url ?? '')?.slice(1) ?? [];
      if (runId && reviewed[record.id]?.runId === runId && reviewed[record.id].evidence) continue;
      const succeeded = statuses.some(status => status.state === 'success');
      const ends = statuses.map(status => PROOF.exec(status.environment_url ?? '')).filter(proof => proof && proof[1] === runId && proof[2] === record.sha).map(proof => proof[3]);
      if (ends.some(end => end.startsWith('dpl_')) || (succeeded && ends.includes('all'))) return open;
      if (ends.includes('none')) continue;
      const job = await jobBehind(read, runId, jobId, record.sha);
      if (job?.name === SETTLE_JOB) { if (job.conclusion === 'success') return open; continue; }
      if (job?.name === FRONTEND_JOB) {
        if (passed(job, STEP.settled) && passed(job, STEP.upload)) return open;
        if (!unsettledUpload(job)) continue;
        // The job that is asking, or the one it is releasing with, is its own to judge; an earlier attempt of the same run is not.
        if (runId === String(own.runId) && String(job.run_attempt) === String(own.attempt)) continue;
      }
      open.push({ runId: runId ?? null, ended: job ? job.status === 'completed' : null });
    }
    if (records.length < 100) break;
  }
  throw new Error('missing baseline');
}
