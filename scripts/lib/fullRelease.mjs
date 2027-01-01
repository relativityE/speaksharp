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
  live: 'Verify production points at this exact upload',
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
  if (question === 'go-ahead' || question === 'still-held') {
    // The Edge job holds the release. Once it has ended, for any reason, its earlier go-ahead no longer counts.
    // The Edge part always lists its migration and account-closure jobs as skipped. That is normal, unless the whole part was skipped.
    const ended = job => job === edge || job.name === 'release-edge' || !['success', 'skipped'].includes(job.conclusion);
    if (jobs.some(job => /^release-edge(?: \/ |$)/.test(job.name) && job.status === 'completed' && ended(job))) return stop('edge_job_ended');
    return edge?.status === 'in_progress' && passed(edge, STEP.goAhead) ? READY : WAIT;
  }
  if (question === 'frontend-done') {
    if (!frontend) return stop('frontend_job_missing');
    if (frontend.status !== 'completed') return WAIT;
    return frontend.conclusion === 'success' && [STEP.upload, STEP.served, STEP.settled, STEP.live].every(name => passed(frontend, name)) ? READY : stop('frontend_not_verified');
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
 * How one frontend job's upload ended, kept in GitHub's lasting record as that job's environment link: the exact run, attempt, commit and
 * job, then the provider's deployment, `none` (nothing was uploaded) or `all` (settle-frontend-upload confirmed every earlier one).
 */
export const proofUrl = ({ runId, attempt, sha, jobId, end }) => `https://speaksharp-public.vercel.app/?releaseProof=${runId}-${attempt}-${sha}-${jobId}-${end}`;
const PROOF = /^https:\/\/speaksharp-public\.vercel\.app\/\?releaseProof=([1-9]\d*)-([1-9]\d*)-([0-9a-f]{40})-([1-9]\d*)-(none|all|dpl_[A-Za-z0-9]+)$/;
const LINK = /^https:\/\/github\.com\/relativityE\/speaksharp\/actions\/runs\/([1-9]\d*)\/job\/([1-9]\d*)$/;
const kind = end => (end.startsWith('dpl_') ? 'finished' : end);

/**
 * What the lasting record alone proves: `finished`, `none`, `all`, `missing` (no proof) or `conflict` (anything that does not add up).
 *
 * GitHub names its own app on the record, but on a status only the person who started the run. So each status must come from that same
 * person and from no other app. Nothing in GitHub's answer tells such a status from one that person's own token wrote, which is why the
 * job itself is asked first, for as long as GitHub still has it.
 */
function lastingProof(record, statuses, runId, jobId) {
  const claims = statuses.filter(status => /releaseProof/.test(status.environment_url ?? ''));
  const own = status => status.creator?.id === record.creator?.id && Number.isSafeInteger(status.creator?.id) && !status.performed_via_github_app;
  if (!statuses.every(own) || new Set(claims.map(status => status.environment_url)).size > 1) return { end: 'conflict' };
  if (!claims.length) return { end: 'missing' };
  const [, run, attempt, sha, job, value] = PROOF.exec(claims[0].environment_url) ?? [];
  // A job ends once. GitHub adds `inactive` later, when a newer record replaces this one.
  const [last, ...more] = statuses.filter(status => ['success', 'failure', 'error'].includes(status.state)), end = value && kind(value);
  const trusted = value && run === runId && job === jobId && sha === record.sha && !more.length && claims.includes(last)
    && (end === 'all' ? last.state === 'success' : end === 'none' ? last.state !== 'success' : true);
  return trusted ? { end, attempt } : { end: 'conflict' };
}

/** What the job's own steps show, while GitHub keeps them: `finished`, `none`, `all` or `open`. */
function endFromJob(job) {
  if (job.name === SETTLE_JOB) return job.status === 'completed' && job.conclusion === 'success' ? 'all' : 'none';
  // Any frontend job that has not ended may still upload, whatever step it is on.
  if (job.name !== FRONTEND_JOB || job.status !== 'completed') return 'open';
  if (passed(job, STEP.settled)) return 'finished';
  // Never picked up by a runner, or stopped before the upload. A lost runner shows neither, so its upload stays open.
  if (job.conclusion === 'skipped' || (!job.runner_id && !(job.steps ?? []).length)) return 'none';
  const uploads = (job.steps ?? []).filter(step => step.name === STEP.upload);
  return uploads.length === 1 && uploads[0].conclusion === 'skipped' ? 'none' : 'open';
}

/**
 * The job behind a record. `gone` only when GitHub answers "not found" for both the job and its run, as it does once it has dropped their
 * details; any other failed read throws. No `job` and not `gone`: what answered is not this workflow's own deliberate run on main.
 */
async function jobBehind(read, runId, jobId, sha) {
  const ask = path => read(`${REPOSITORY}/actions/${path}`).catch(error => { if (error?.status === 404) return null; throw error; });
  const [run, job] = await Promise.all([ask(`runs/${runId}`), ask(`jobs/${jobId}`)]);
  const own = run?.path === '.github/workflows/production-release.yml' && run.event === 'workflow_dispatch' && run.head_branch === 'main' && String(run.id) === runId;
  const matches = own && job && String(job.id) === jobId && String(job.run_id) === runId && job.head_sha === sha && run.head_sha === sha;
  return { gone: run === null && job === null, job: matches ? job : null };
}

/** One record: how its upload ended, or `open` with what is known about it. */
async function judge(read, record, statuses) {
  const links = new Set(statuses.map(status => status.log_url));
  const [runId, jobId] = links.size === 1 ? LINK.exec([...links][0] ?? '')?.slice(1) ?? [] : [];
  const found = { id: record.id, runId: runId ?? null, attempt: null, jobId: jobId ?? null, sha: record.sha, ended: null, end: 'open' };
  if (!jobId) return found;
  const proof = lastingProof(record, statuses, runId, jobId), { gone, job } = await jobBehind(read, runId, jobId, record.sha);
  // The proof stands by itself only once the job is gone. Until then the two must agree.
  if (gone) return proof.attempt ? { ...found, attempt: proof.attempt, ended: true, end: proof.end } : found;
  if (!job) return found;
  const end = endFromJob(job), attempt = String(job.run_attempt);
  const agrees = proof.end === 'missing' || (proof.end === end && proof.attempt === attempt);
  return { ...found, attempt, frontend: job.name === FRONTEND_JOB, ended: job.status === 'completed', end: agrees ? end : 'open' };
}

/**
 * Every frontend upload whose end is unproven, newest first. GitHub's locks end with the job that held them, but a cancelled upload may
 * still finish at the provider and replace a later one.
 *
 * GitHub itself writes a deployment record for each job of the `production-frontend` environment before that job starts, naming its
 * commit, run and job, and keeps it after the run's own details are gone (about two days). So that history is the durable record. Each
 * record is judged by itself: a later release clears nothing before it. Only settle-frontend-upload does, because it passes only after the
 * provider answered for every open upload one by one; running it now and then also keeps this history short to read.
 *
 * Time passing, the version production serves, or an upload the provider does not list proves nothing. A missing, foreign, incomplete or
 * unreadable history throws.
 */
export async function unsettledUploads(read, own = {}, { reviewed = REVIEWED_ENDS } = {}) {
  const open = [];
  let last = Infinity;
  for (let page = 1; page <= 10; page++) {
    const records = await read(`${REPOSITORY}/deployments?environment=production-frontend&per_page=100&page=${page}`);
    if (!Array.isArray(records)) throw new Error('missing records');
    for (const record of records) {
      if (!Number.isSafeInteger(record.id) || record.id >= last) throw new Error('unordered records');
      last = record.id;
    }
    const since = records.filter(record => record.id > PROVEN_THROUGH);
    for (let first = 0; first < since.length; first += 10) {
      const judged = await Promise.all(since.slice(first, first + 10).map(async record => {
        // Only GitHub's own job runner writes these. Nothing else may add to this history.
        if (record.performed_via_github_app?.slug !== 'github-actions' || record.task !== 'deploy' || record.ref !== 'main') throw new Error('foreign record');
        const statuses = await read(`${REPOSITORY}/deployments/${record.id}/statuses?per_page=100`);
        if (!Array.isArray(statuses) || statuses.length >= 100) throw new Error('incomplete statuses');
        return judge(read, record, statuses);
      }));
      for (const upload of judged) {
        if (upload.end === 'all') return open;
        if (upload.end !== 'open') continue;
        const exception = reviewed[upload.id];
        if (upload.runId && exception?.runId === upload.runId && exception.evidence) continue;
        // The job that is asking, or the one it is releasing with, is its own to judge; an earlier attempt of the same run is not.
        if (upload.frontend && upload.runId === String(own.runId) && upload.attempt === String(own.attempt)) continue;
        open.push({ runId: upload.runId, attempt: upload.attempt, jobId: upload.jobId, sha: upload.sha, ended: upload.ended });
      }
    }
    if (records.length > since.length) {
      if (records[since.length].id === PROVEN_THROUGH) return open;
      break;
    }
    if (records.length < 100) break;
  }
  throw new Error('missing baseline');
}
