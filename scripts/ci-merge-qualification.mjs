// CI-GATE (#1328) — fail-closed merge qualification.
//
// WHY THIS EXISTS. A workflow-level `success` is not evidence that anything ran. On a Draft PR the
// substantive lane is gated behind `scope.outputs.full_required`, every substantive job reports
// `skipped`, and `report` — which carries `if: always() && !cancelled()` — still succeeds. GitHub does
// not fail a run for skipped jobs, so the run concludes `success` having executed no build, no unit
// shard, no e2e shard, and no evidence job.
//
// That is not hypothetical. #1306 was ACCEPTED and merged at head d89213f4 on run 32686056839, which
// reported success with build / e2e-shard / unit-shard / edge-tests / full-evidence all skipped. No
// test executed at that head and `main` went red across 16 e2e spec files on merge. Run 32742595731 is
// a second, captured specimen of the identical shape.
//
// THE DECISION IS PURE so every rejection path is unit-falsifiable without spending a CI cycle: the
// workflow's only job is to collect `needs.<job>.result` and hand this function a map.
//
// FAIL CLOSED means exactly that: qualification requires an explicit `success` from every required
// job. `skipped`, `cancelled`, `failure`, an unknown state, `null`, and a MISSING key are all
// rejections. A guard that only rejects the failures it can name is not a guard — a job silently
// dropped from the workflow's `needs:` list must break qualification, not vanish from it.

/**
 * Jobs that must each report `success` before a run may be called merge-qualified.
 *
 * `e2e` and `unit-shard` are matrix parents: GitHub reports a matrix parent as `success` only when
 * every leg succeeded, so naming the parent covers all shards without hardcoding a shard count that
 * would silently stop matching if the matrix were resized.
 *
 * `draft-checks` is deliberately ABSENT. It is diagnostic feedback, never authority — including it
 * would let the draft lane contribute to qualification, which is the precise defect this prevents.
 */
export const REQUIRED_JOBS = Object.freeze([
  'scope',
  'build',
  // #1837: the code quality gate is its own parallel job. unit-coverage-merge already refuses to pass without it,
  // but it is required here directly so qualification never rests on that indirection alone.
  'quality',
  'edge-tests',
  'unit-shard',
  'unit-coverage-merge',
  'e2e',
  'health-check',
  'full-evidence',
]);

/** The only conclusion that may contribute to qualification. */
const PASSING = 'success';

/**
 * Decide whether a run is merge-qualified.
 *
 * @param {object} input
 * @param {unknown} input.fullRequired  `scope.outputs.full_required` as the workflow saw it (string
 *   'true' from GitHub expressions, or a real boolean when called from tests).
 * @param {Record<string, unknown>} input.results  job name -> `needs.<job>.result`.
 * @param {readonly string[]} [input.required]  override for tests; defaults to REQUIRED_JOBS.
 * @returns {{qualified: boolean, reasons: string[], evaluated: Array<{job: string, result: string}>}}
 */
export function evaluateMergeQualification({ fullRequired, results, required = REQUIRED_JOBS } = {}) {
  const reasons = [];

  // A non-object `results` must not be coerced into "nothing to check, therefore fine".
  const map = (results && typeof results === 'object' && !Array.isArray(results)) ? results : null;
  if (map === null) {
    return {
      qualified: false,
      reasons: ['results_not_provided'],
      evaluated: [],
    };
  }

  // The full lane must have been REQUESTED at all. Without this a draft/partial run whose required
  // jobs are all absent would be judged only by the loop below; this states the intent directly and
  // gives the operator the accurate reason rather than eight identical "missing" lines.
  const full = fullRequired === true || fullRequired === 'true';
  if (!full) {
    reasons.push('full_lane_not_required:draft_or_partial_run_is_not_merge_qualified');
  }

  const evaluated = [];
  for (const job of required) {
    // `in` rather than a truthiness check: a job present with result `null` is a different failure
    // from a job that was never wired into `needs:`, and both must be rejected with the right reason.
    const present = Object.prototype.hasOwnProperty.call(map, job);
    const raw = present ? map[job] : undefined;
    const result = (raw === null || raw === undefined || raw === '') ? (present ? 'empty' : 'missing') : String(raw);
    evaluated.push({ job, result });
    if (result !== PASSING) reasons.push(`${job}:${result}`);
  }

  return { qualified: reasons.length === 0, reasons, evaluated };
}

/**
 * Render the decision for a workflow log / step summary. Reason codes only — job names and
 * conclusions are not sensitive, but nothing else is echoed.
 */
export function formatQualification(decision) {
  const lines = decision.evaluated.map(({ job, result }) =>
    `${result === PASSING ? 'ok  ' : 'FAIL'}  ${job}: ${result}`);
  lines.push(decision.qualified
    ? 'MERGE-QUALIFIED: every required job reported success'
    : `NOT MERGE-QUALIFIED: ${decision.reasons.join(', ')}`);
  return lines.join('\n');
}

/**
 * A push to the default branch verifies code that is already merged. It must never mint or preserve
 * a pre-merge authority claim, even when every product job passes.
 */
export function formatPostMergeVerification(decision) {
  const lines = decision.evaluated.map(({ job, result }) =>
    `${result === PASSING ? 'ok  ' : 'FAIL'}  ${job}: ${result}`);
  lines.push(decision.qualified
    ? 'POST-MERGE VERIFIED: every required product job reported success; not merge qualification authority'
    : `POST-MERGE VERIFICATION FAILED: ${decision.reasons.join(', ')}`);
  return lines.join('\n');
}

/**
 * Applicable credential-free DB/STT checks are independent PR workflows, so
 * their conclusions do not appear in CI's needs map. Gate their EXISTING
 * runs; do not dispatch a second suite or infer success from a skipped job.
 */
import { posix } from 'node:path';
import { SHARED_PATHS as DB_SHARED, SUITE_PATHS, selectSuites } from './db-contract-matrix-scope.mjs';
import { SHARED_SCOPE_PATHS as STT_SHARED, LANE_PATHS, selectPaths as selectSttLanes } from './stt-evidence-workflow-scope.mjs';

const SPECIALIZED = Object.freeze({
  db: Object.freeze({ file: 'db-contract-matrix.yml', patterns: [...DB_SHARED, ...Object.values(SUITE_PATHS).flat()] }),
  stt: Object.freeze({ file: 'stt-evidence.yml', patterns: [...STT_SHARED, ...Object.values(LANE_PATHS).flat()] }),
});
const PG = [15, 16, 17];
const matrix = (template, members = PG) => members.map(value => template.replace('{}', String(value)));
export const DB_JOB_NAMES = Object.freeze({
  analytics: matrix('eight-item matrix (postgres:{})'),
  contention: matrix('two-backend contention (postgres:{})'),
  progress_mode: matrix('mode/tuple matrix (postgres:{})'),
  security_acl: matrix('ACL/path matrix (postgres:{})'),
  commercial_trial: matrix('trial/expiry/ACL (postgres:{})'),
  webhook_snapshot: matrix('snapshot identity/concurrency (postgres:{})'),
  account_closure: [
    ...matrix('Supabase 17.6.1.155 {}', [
      'main-completion-billing-129', 'main-coaching-retirement-129', 'main-start-abandonment-130',
      'main-feedback-fence-131', 'main-payment-wall-132', 'main-practice-privacy-133',
      'main-repeat-tip-134', 'main-save-journal-cleanup-135', 'main-completion-settlement-136',
      'main-completion-qualification-137', 'main-take-crosses-expiry-138', 'main-at-cap-lease-139',
      'main-at-cap-first-completion-140',
    ]),
    'Deleted-account save-journal cleanup (native PostgreSQL)',
    'Run-owned recovery Auth lookup (disposable Supabase Auth)',
  ],
  partial_apply: matrix('db push partial-apply (postgres:{})', [15, 17]),
  feedback_postgrest: matrix('Share Feedback PostgREST (postgres:{})', [16, 17]),
  practice_streak: matrix('fifteen-item streak matrix (postgres:{})'),
  progress: matrix('progress integrity matrix (postgres:{})'),
  postgrest: matrix('PostgREST contract (postgres:{})', [16, 17]),
  retention_current: matrix('Current retention contract / PG{} NOSUPERUSER'),
  retention_lint: ['plpgsql_check RED/GREEN (postgres:17)'],
  session_policy: matrix('policy (PostgreSQL {})'),
  session_acl: matrix('ACL (PostgreSQL {})'),
  retention_identity: ['postgres-17-function-identity'],
});
export const STT_JOB_NAMES = Object.freeze({
  corpus: ['corpus-lane'],
  worker: ['private-v2-production-worker-one-thread-request-config'],
});
const validPath = p => typeof p === 'string' && p.length > 0 && !p.includes('\0');
const unique = values => new Set(values).size === values.length;
const positive = n => Number.isSafeInteger(n) && n > 0;
const sha = s => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
const asDate = iso => typeof iso === 'string' ? Date.parse(iso) : NaN;
const chosen = (selection, names) => ['scope', ...Object.entries(selection)
  .filter(([, enabled]) => enabled).flatMap(([lane]) => names[lane] ?? (() => { throw new Error('unknown-specialized-lane'); })())];

/** Scope mirrors both existing path unions and each workflow's own lane selector. */
export function applicableSpecializedJobs(paths) {
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(validPath))
    throw new Error('specialized-scope-unknown');
  const matches = scope => paths.some(path => scope.patterns.some(pattern => posix.matchesGlob(path, pattern)));
  return {
    ...(matches(SPECIALIZED.db) ? { [SPECIALIZED.db.file]: chosen(selectSuites(paths), DB_JOB_NAMES) } : {}),
    ...(matches(SPECIALIZED.stt) ? { [SPECIALIZED.stt.file]: chosen(selectSttLanes(paths), STT_JOB_NAMES) } : {}),
  };
}

const fail = reason => ({ qualified: false, reason, pending: false });
const wait = reason => ({ qualified: false, reason, pending: true });
const ok = () => ({ qualified: true, reason: 'specialized-green', pending: false });

function currentPull(pull, binding) {
  return pull?.number === binding.prNumber && pull.state === 'open' && pull.draft === false
    && pull.head?.sha === binding.headSha && pull.base?.sha === binding.baseSha && pull.base?.ref === 'main'
    && pull.head?.repo?.full_name === binding.repository && pull.base?.repo?.full_name === binding.repository
    && positive(pull.base?.repo?.id) && pull.base.repo.id === pull.head.repo.id
    && (binding.repositoryId === undefined || pull.base.repo.id === binding.repositoryId)
    && (binding.changedFiles === undefined || pull.changed_files === binding.changedFiles)
    && positive(pull.changed_files) && pull.changed_files <= 3000;
}

/** GitHub PR file pagination is bounded at 3000; unread/missing pages fail closed. Preserve both sides of renames. */
async function changedPrPaths(read, endpoint, pull) {
  const files = [];
  for (let page = 1; files.length < pull.changed_files; page += 1) {
    const part = await read(endpoint + '/files?per_page=100&page=' + page);
    const size = Math.min(100, pull.changed_files - files.length);
    if (!Array.isArray(part) || part.length !== size) throw new Error('specialized-pr-files-incomplete');
    files.push(...part);
  }
  if (files.length !== pull.changed_files || !files.every(file => validPath(file?.filename)
      && (file.status !== 'renamed' || validPath(file.previous_filename)))
      || !unique(files.map(file => file.filename))) throw new Error('specialized-pr-files-malformed');
  return [...new Set(files.flatMap(file => [file.filename, ...(file.previous_filename ? [file.previous_filename] : [])]))];
}

function latestRun(list, binding, file) {
  const runs = list?.workflow_runs;
  if (!Array.isArray(runs) || list.total_count !== runs.length || runs.length > 100
      || !runs.every(r => positive(r?.id) && Number.isFinite(asDate(r.created_at))) || !unique(runs.map(r => r.id)))
    return { decision: fail('specialized-run-list-incomplete') };
  if (!runs.length) return { decision: wait('specialized-run-missing') };
  // The newest exact-head workflow observation controls; an old success may
  // never rescue a newer failed, pending, malformed or differently bound run.
  const run = [...runs].sort((a, b) => asDate(b.created_at) - asDate(a.created_at) || b.id - a.id)[0];
  if (!boundRun(run, binding, file)) return { decision: fail('specialized-run-misbound') };
  if (run.status !== 'completed') return { decision: wait('specialized-run-pending') };
  if (run.conclusion !== 'success') return { decision: fail('specialized-run-not-green') };
  return { run };
}

function boundRun(run, binding, file) {
  const prs = run?.pull_requests;
  return positive(run?.id) && positive(run.run_attempt) && run.path === '.github/workflows/' + file
    && run.event === 'pull_request' && run.head_sha === binding.headSha
    && run.repository?.full_name === binding.repository && run.repository?.id === binding.repositoryId
    && run.head_repository?.full_name === binding.repository && run.head_repository?.id === binding.repositoryId
    && Array.isArray(prs) && prs.some(pr => pr?.number === binding.prNumber
      && pr.head?.sha === binding.headSha && pr.base?.sha === binding.baseSha && pr.base?.ref === 'main'
      && pr.head.repo?.id === binding.repositoryId && pr.base.repo?.id === binding.repositoryId);
}

function sameAttempt(a, b) {
  return a.id === b.id && a.run_attempt === b.run_attempt && a.status === b.status && a.conclusion === b.conclusion;
}

// Movement is judged between two readings of the same endpoint. GitHub's attempt record keeps its own updated_at, which
// can differ by a second from the list's for an unchanged run, so the two endpoints' times are never compared.
function sameRun(a, b) {
  return sameAttempt(a, b) && a.updated_at === b.updated_at;
}

/** Reject a successful workflow whose selected lane was actually skipped, omitted or taken from another attempt. */
function expectedJobsGreen(response, run, names) {
  const jobs = response?.jobs;
  if (!Array.isArray(jobs) || response.total_count !== jobs.length || jobs.length > 100
      || !jobs.every(j => positive(j?.id) && j.run_id === run.id
        // The request is already for one attempt; GitHub may omit the field, but a value that is present must be that attempt.
        && (!Object.hasOwn(j, 'run_attempt') || j.run_attempt === run.run_attempt)
        && j.head_sha === run.head_sha)
      || !unique(jobs.map(j => j.id))) return false;
  const started = asDate(run.run_started_at);
  const updated = asDate(run.updated_at);
  if (!Number.isFinite(started) || !Number.isFinite(updated)) return false;
  return names.every(name => {
    const matching = jobs.filter(job => job.name === name);
    const [job] = matching;
    return matching.length === 1 && job.status === 'completed' && job.conclusion === 'success'
      && asDate(job.started_at) >= started && asDate(job.completed_at) >= asDate(job.started_at)
      && asDate(job.completed_at) <= updated;
  });
}

async function auditWorkflow(read, repo, binding, file, expected) {
  const listPath = repo + '/actions/workflows/' + file + '/runs?event=pull_request&head_sha=' + binding.headSha + '&per_page=100';
  const observed = latestRun(await read(listPath), binding, file);
  if (observed.decision) return observed.decision;
  const run = observed.run;
  const attemptPath = repo + '/actions/runs/' + run.id + '/attempts/' + run.run_attempt;
  const detail = await read(attemptPath);
  if (!boundRun(detail, binding, file) || !sameAttempt(detail, run)) return fail('specialized-attempt-misbound');
  const jobList = await read(attemptPath + '/jobs?per_page=100');
  if (!expectedJobsGreen(jobList, detail, expected)) return fail('specialized-required-job-not-green');
  const again = await read(attemptPath);
  if (!boundRun(again, binding, file) || !sameAttempt(again, run)) return fail('specialized-attempt-misbound');
  if (!sameRun(detail, again)) return wait('specialized-run-moved');
  const final = latestRun(await read(listPath), binding, file);
  if (final.decision) return final.decision;
  return sameRun(run, final.run) ? ok() : wait('specialized-run-moved');
}

/** Read-only qualification, callable by CI and the trusted merge executor. No run creation or settings mutation. */
export async function verifySpecializedQualification({
  repository, prNumber, headSha, baseSha, read,
  waitMs = 0, intervalMs = 15000, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
} = {}) {
  if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !positive(prNumber)
      || !sha(headSha) || !sha(baseSha) || typeof read !== 'function')
    return fail('specialized-input-not-exact');
  const repo = '/repos/' + repository;
  const endpoint = repo + '/pulls/' + prNumber;
  const binding = { repository, prNumber, headSha, baseSha };
  try {
    const initial = await read(endpoint);
    if (!currentPull(initial, binding)) return fail('specialized-pr-moved');
    binding.repositoryId = initial.base.repo.id;
    binding.changedFiles = initial.changed_files;
    const paths = await changedPrPaths(read, endpoint, initial);
    const scopes = applicableSpecializedJobs(paths);
    const checkLivePull = async () => currentPull(await read(endpoint), binding);
    if (!await checkLivePull()) return fail('specialized-pr-moved');
    const deadline = now() + waitMs;
    // Both independent workflows run concurrently. Reads also proceed in
    // parallel, with a finite deadline; no repeated suite is dispatched.
    for (;;) {
      const decisions = await Promise.all(Object.entries(scopes).map(async ([file, expected]) =>
        ({ file, ...await auditWorkflow(read, repo, binding, file, expected) })));
      const refused = decisions.find(d => !d.qualified && !d.pending);
      if (refused) return refused;
      const pending = decisions.find(d => !d.qualified);
      if (!await checkLivePull()) return fail('specialized-pr-moved');
      if (!pending) return { ...ok(), scopes: Object.keys(scopes) };
      const remaining = deadline - now();
      if (!(remaining > 0)) return pending;
      await sleep(Math.min(remaining, intervalMs));
    }
  } catch {
    return fail('specialized-evidence-unreadable');
  }
}

/** Fixed-origin authenticated GET, bound timeout; never log provider response or secret values. */
export function specializedGitHubReader(token) {
  if (typeof token !== 'string' || !token) throw new Error('specialized-token-missing');
  return async path => {
    if (!path.startsWith('/repos/')) throw new Error('specialized-unsafe-api-path');
    const response = await fetch('https://api.github.com' + path, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('specialized-api-error');
    return response.json();
  };
}

