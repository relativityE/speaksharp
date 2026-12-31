import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// full-evidence starts after `build`, when every test job of its run is already queued ahead of it, and executes the
// changed tests while they run. Before it downloads or consumes any upstream evidence, this check requires the SAME
// upstream results that `needs:` + "Require Upstream Success" required before:
//
//   unit-coverage-merge, edge-tests, build, health-check and every e2e shard: success;
//   historical CI listings may include j1d-smoke; current CI keeps it as a separate manual workflow;
//   lighthouse-advisory: finished, any conclusion (advisory, as before; its report is downloaded, so it must be done).
//
// FAIL CLOSED. Only this run, this attempt and this head count. A failed, cancelled, skipped, neutral, unknown or
// ambiguous (duplicate or unexpected name) result blocks at once. A job that is not listed yet may still be created
// (GitHub lists a job only once its own `needs` are met), so the wait polls; still missing or unfinished at the
// deadline blocks. An API error, an unreadable page or a partial listing is never success: that poll is retried.
//
// RERUNS. The listing is `attempts/{GITHUB_RUN_ATTEMPT}/jobs`: on "Re-run failed jobs" GitHub carries the jobs it did
// not re-run into the new attempt (same run_attempt, original started_at) and lists a re-run job only once it is
// created again. A result is accepted only if it STARTED AFTER every job it needs (from ci.yml) completed in this same
// listing. A pass that predates a re-run of its own upstream is stale: it is neither accepted nor allowed to block, and
// the wait continues until the fresh result or the deadline. So an old pass cannot stand in for a newer failure.
//
// E2E STARTS BEFORE BUILD. Each e2e shard `needs` only scope and deps-prep, sets up its browsers while build runs, and
// waits in-job for this attempt's build to succeed (BUILD_WAIT_POLICY, `UPSTREAM_WAIT=build`) before it downloads the
// build. So an e2e pass counts here only if it also FINISHED AFTER build finished in this listing (`settledAfter`): a pass
// that finished first predates this build and is stale. A failed e2e result blocks, unless it finished before this
// build even started (an earlier round, still being re-run).
//
// UPSTREAM_POLICY is a fixed list. tests/unit/ciFullEvidenceUpstreamWait.test.js derives the same list and graph from
// ci.yml and fails if a job is added to, dropped from or resized in the workflow without updating it here.

export const E2E_SHARDS = Object.freeze([1, 2, 3, 4]);
export const UNIT_SHARDS = Object.freeze([1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * The wait policy for a given matrix. Production uses UPSTREAM_POLICY (the ci.yml matrix); the replay tests build the
 * policy a recorded run actually had, so real job listings from before a matrix resize still replay exactly.
 */
export function upstreamPolicy({ unitShards, e2eShards, historicalSmoke = true }) {
  const e2eNames = e2eShards.map((n) => `e2e-shard-${n}`);
  const unitNames = unitShards.map((n) => `unit-shard-${n}`);
  return Object.freeze({
    /** ci.yml job id -> the job names the Actions API lists for it, and what it must end as. */
    jobs: Object.freeze([
      { job: 'unit-coverage-merge', names: ['unit-coverage-merge'], family: 'unit-coverage-merge', must: 'success' },
      { job: 'edge-tests', names: ['edge-tests'], family: 'edge-tests', must: 'success' },
      { job: 'build', names: ['build'], family: 'build', must: 'success' },
      { job: 'health-check', names: ['health-check'], family: 'health-check', must: 'success' },
      { job: 'e2e', names: e2eNames, family: 'e2e', must: 'success' },
      { job: 'lighthouse-advisory', names: ['lighthouse-advisory'], family: 'lighthouse-advisory', must: 'finished' },
      // A reusable-workflow job is listed as "<caller> / <called job>" when it runs and as the bare caller id when skipped.
      ...(historicalSmoke ? [{ job: 'j1d-smoke', names: null, prefix: 'j1d-smoke / ', family: 'j1d-smoke', must: 'success', onlyWhen: 'smokeRequired' }] : []),
    ].map((entry) => Object.freeze({ ...entry, names: entry.names && Object.freeze(entry.names) }))),
    /** API name -> the API names it `needs` in ci.yml (for the freshness check). Every chain starts at scope. */
    needs: Object.freeze({
      'unit-coverage-merge': Object.freeze(['scope', ...unitNames, 'quality']),
      'edge-tests': Object.freeze(['scope']),
      build: Object.freeze(['scope']),
      'health-check': Object.freeze(['scope', ...e2eNames]),
      ...Object.fromEntries(e2eNames.map((n) => [n, Object.freeze(['scope', 'deps-prep'])])),
      'lighthouse-advisory': Object.freeze(['scope', 'build']),
      ...(historicalSmoke ? { 'j1d-smoke': Object.freeze(['scope']) } : {}),
    }),
    /** API name -> jobs it waits for in-job instead of through `needs`: a pass must finish after they finish. */
    settledAfter: Object.freeze(Object.fromEntries(e2eNames.map((n) => [n, Object.freeze(['build'])]))),
  });
}

export const UPSTREAM_POLICY = upstreamPolicy({ unitShards: UNIT_SHARDS, e2eShards: E2E_SHARDS, historicalSmoke: false });

/** What each e2e shard waits for before it downloads the build: this attempt's build, success, after this scope. */
export const BUILD_WAIT_POLICY = Object.freeze({
  jobs: Object.freeze([Object.freeze({ job: 'build', names: Object.freeze(['build']), family: 'build', must: 'success' })]),
  needs: Object.freeze({ build: Object.freeze(['scope']) }),
  settledAfter: Object.freeze({}),
});

/** `UPSTREAM_WAIT` -> the policy and the name its step summary and error use. Anything else is refused. */
export const WAITS = Object.freeze({
  'full-evidence': Object.freeze({ policy: UPSTREAM_POLICY, title: 'full-evidence upstream wait', subject: 'required upstream work is not all successful', skipping: 'evidence aggregation' }),
  build: Object.freeze({ policy: BUILD_WAIT_POLICY, title: 'e2e build wait', subject: 'this run\'s build did not succeed', skipping: 'the e2e shard' }),
});

export const DEFAULT_DEADLINE_MINUTES = 45;
export const DEFAULT_INTERVAL_SECONDS = 10;
const MAX_PAGES = 10;
const SHA = /^[0-9a-f]{40}$/;

const time = (value) => {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(ms) ? ms : null;
};

/** The family a listed name belongs to, so an unexpected name such as an unexpanded skipped matrix is never ignored. */
function familyOf(name, policy) {
  if (typeof name !== 'string') return null;
  if (name === 'e2e' || name.startsWith('e2e-shard-')) return 'e2e';
  if (name === 'j1d-smoke' || name.startsWith('j1d-smoke ')) return 'j1d-smoke';
  for (const entry of policy.jobs) if (entry.names?.includes(name)) return entry.family;
  return null;
}

function bindingProblem(job, bind) {
  if (!job || typeof job !== 'object') return 'unreadable job record';
  if (String(job.run_id) !== String(bind.runId)) return `${job.name}: run ${job.run_id} is not this run`;
  if (String(job.run_attempt) !== String(bind.runAttempt)) return `${job.name}: attempt ${job.run_attempt} is not this attempt`;
  if (job.head_sha !== bind.headSha) return `${job.name}: head ${job.head_sha} is not this head`;
  return null;
}

/**
 * Pure decision on one complete listing of this attempt's jobs.
 * @returns {{state: 'ready'|'wait'|'blocked', reasons: string[], table: Array<{name: string, status: string}>}}
 */
export function evaluateUpstream(jobs, { runId, runAttempt, headSha, smokeRequired }, policy = UPSTREAM_POLICY) {
  const blocked = [], waiting = [], table = [];
  if (!Array.isArray(jobs)) return { state: 'blocked', reasons: ['job listing is not a list'], table };
  if (!SHA.test(String(headSha ?? ''))) return { state: 'blocked', reasons: ['expected head is not a 40-hex SHA'], table };
  const byName = new Map();
  for (const job of jobs) {
    const name = job?.name;
    if (typeof name !== 'string') { blocked.push('unnamed job record'); continue; }
    byName.set(name, [...(byName.get(name) ?? []), job]);
  }
  const smoke = smokeRequired === true || smokeRequired === 'true';

  // Freshness: a finished result counts only if it started after every job it needs completed in THIS listing.
  const stale = (name, job) => {
    const started = time(job.started_at);
    for (const up of policy.needs[familyOf(name, policy) === 'j1d-smoke' ? 'j1d-smoke' : name] ?? ['scope']) {
      const records = byName.get(up) ?? [];
      if (records.length !== 1) return `${name}: its upstream ${up} is ${records.length ? 'ambiguous' : 'not listed'}`;
      const done = records[0].status === 'completed' ? time(records[0].completed_at) : null;
      if (done === null) return `${name}: its upstream ${up} has not finished in this attempt`;
      if (started === null || started < done) return `${name}: started before its upstream ${up} finished (older result)`;
    }
    for (const up of policy.settledAfter?.[name] ?? []) {
      const records = byName.get(up) ?? [];
      if (records.length !== 1) return `${name}: its upstream ${up} is ${records.length ? 'ambiguous' : 'not listed'}`;
      const finished = time(job.completed_at);
      if (job.conclusion === 'success') {
        const done = records[0].status === 'completed' ? time(records[0].completed_at) : null;
        if (done === null) return `${name}: its upstream ${up} has not finished in this attempt`;
        if (finished === null || finished < done) return `${name}: passed before its upstream ${up} finished (older result)`;
      } else {
        const began = time(records[0].started_at);
        if (began !== null && finished !== null && finished < began) return `${name}: ended before its upstream ${up} started (older result)`;
      }
    }
    return null;
  };

  const judge = (entry, name, records) => {
    if (records.length > 1) { blocked.push(`${name}: ${records.length} records (ambiguous)`); table.push({ name, status: 'ambiguous' }); return; }
    if (records.length === 0) { waiting.push(`${name}: not listed yet`); table.push({ name, status: 'not listed' }); return; }
    const [job] = records;
    const bad = bindingProblem(job, { runId, runAttempt, headSha });
    if (bad) { blocked.push(bad); table.push({ name, status: 'wrong binding' }); return; }
    if (job.status !== 'completed') { waiting.push(`${name}: ${job.status ?? 'unknown status'}`); table.push({ name, status: String(job.status) }); return; }
    const old = stale(name, job);
    if (old) { waiting.push(old); table.push({ name, status: 'older result, waiting' }); return; }
    const conclusion = job.conclusion ?? 'none';
    table.push({ name, status: conclusion });
    if (entry.must === 'finished') return; // advisory: done is enough, any conclusion (unchanged policy)
    if (conclusion !== 'success') blocked.push(`${name}: ${conclusion}`);
  };

  for (const entry of policy.jobs) {
    if (entry.onlyWhen === 'smokeRequired' && !smoke) continue;
    if (entry.prefix) {
      const ran = [...byName.entries()].filter(([name]) => name.startsWith(entry.prefix));
      const skipped = byName.get(entry.job) ?? [];
      for (const job of skipped) {
        if (job.status === 'completed') { blocked.push(`${entry.job}: required but ${job.conclusion ?? 'none'}`); table.push({ name: entry.job, status: job.conclusion ?? 'none' }); }
        else { waiting.push(`${entry.job}: ${job.status}`); table.push({ name: entry.job, status: String(job.status) }); }
      }
      if (ran.length > 1) { blocked.push(`${entry.job}: ${ran.length} differently named runs (ambiguous)`); continue; }
      if (ran.length === 1) judge(entry, ran[0][0], ran[0][1]);
      else if (!skipped.length) { waiting.push(`${entry.job}: not listed yet`); table.push({ name: entry.job, status: 'not listed' }); }
      continue;
    }
    for (const name of entry.names) judge(entry, name, byName.get(name) ?? []);
  }

  // Unexpected names in a required family (e.g. "e2e-shard-${{ matrix.shard }}" when the matrix was skipped, or a resized
  // matrix): a finished one blocks, an unfinished one is waited on. None is silently ignored.
  for (const [name, records] of byName) {
    const family = familyOf(name, policy);
    const entry = policy.jobs.find((e) => e.family === family);
    if (!entry || (entry.onlyWhen === 'smokeRequired' && !smoke)) continue;
    if (entry.names?.includes(name) || (entry.prefix && (name.startsWith(entry.prefix) || name === entry.job))) continue;
    for (const job of records) {
      if (job.status === 'completed') blocked.push(`${name}: unexpected ${family} job ended ${job.conclusion ?? 'none'}`);
      else waiting.push(`${name}: unexpected ${family} job is ${job.status}`);
      table.push({ name, status: `unexpected ${job.status === 'completed' ? job.conclusion : job.status}` });
    }
  }

  if (blocked.length) return { state: 'blocked', reasons: blocked, table };
  if (waiting.length) return { state: 'wait', reasons: waiting, table };
  return { state: 'ready', reasons: [], table };
}

/**
 * Read every page of `attempts/{attempt}/jobs`. Returns {ok: true, jobs} only for a complete, consistent listing;
 * any HTTP error, bad JSON, changed or unmet total_count, or too many pages is {ok: false} (never success).
 */
export async function readAttemptJobs({ fetchImpl, apiUrl, repository, runId, runAttempt, token }) {
  const jobs = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = `${apiUrl}/repos/${repository}/actions/runs/${runId}/attempts/${runAttempt}/jobs?per_page=100&page=${page}`;
    let response, body;
    try {
      response = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    } catch (error) {
      return { ok: false, reason: `request failed: ${error?.name ?? 'error'}` };
    }
    if (!response || response.status !== 200) {
      const retryAfter = Number(response?.headers?.get?.('retry-after'));
      return { ok: false, reason: `HTTP ${response?.status ?? 'none'}`, retryAfterMs: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined };
    }
    try { body = await response.json(); } catch { return { ok: false, reason: 'unreadable JSON' }; }
    if (!body || !Number.isInteger(body.total_count) || !Array.isArray(body.jobs)) return { ok: false, reason: 'unexpected listing shape' };
    if (total === null) total = body.total_count;
    else if (total !== body.total_count) return { ok: false, reason: 'job count changed between pages' };
    jobs.push(...body.jobs);
    if (jobs.length > total) return { ok: false, reason: 'more jobs than the listing total' };
    if (jobs.length === total) {
      const ids = new Set(jobs.map((j) => j?.id));
      if (ids.size !== jobs.length) return { ok: false, reason: 'duplicate job ids across pages' };
      return { ok: true, jobs };
    }
    if (body.jobs.length === 0) return { ok: false, reason: 'listing ended before its total' };
  }
  return { ok: false, reason: 'too many pages' };
}

/** Listing failures that may be GitHub's side alone (a 5xx or no response), where the check-suite read is tried instead. */
export const FALLBACK_REASON = /^(HTTP 5\d\d|request failed: .*)$/;
/** At most one fallback read per this many ms: it costs two requests where the listing costs one. */
export const FALLBACK_MIN_PAUSE_MS = 15_000;

/**
 * FALLBACK when the jobs listing itself errors (GitHub returned 5xx on `attempts/{n}/jobs` for whole runs on 2026-12-04,
 * while the check-suite read kept working). Reads THIS run's own check suite and returns the same job-shaped records
 * for evaluateUpstream, or {ok: false} (never success) on anything unexpected. Bound to this run and attempt by construction:
 *  - the run is read by its own id, and must be this id, this head and attempt 1. A later attempt can exist only after this
 *    attempt has completed, and this job is still running, so every check run in the suite is this attempt's. Any other
 *    attempt is refused here (the listing stays the only source for re-runs);
 *  - the suite is the run's own `check_suite_id`; every record must name that suite and come from the github-actions app;
 *  - pages must agree on total_count and end exactly at it, with no duplicate ids (as the listing).
 * The records keep their own head SHA, so evaluateUpstream's head binding still applies to each.
 */
export async function readSuiteJobs({ fetchImpl, apiUrl, repository, runId, runAttempt, token, headSha }) {
  const get = async (url) => {
    let response;
    try {
      response = await fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
    } catch (error) {
      return { ok: false, reason: `request failed: ${error?.name ?? 'error'}` };
    }
    if (!response || response.status !== 200) return { ok: false, reason: `HTTP ${response?.status ?? 'none'}` };
    try { return { ok: true, body: await response.json() }; } catch { return { ok: false, reason: 'unreadable JSON' }; }
  };
  if (String(runAttempt) !== '1') return { ok: false, reason: 'check-suite read is only for attempt 1' };
  const run = await get(`${apiUrl}/repos/${repository}/actions/runs/${runId}`);
  if (!run.ok) return { ok: false, reason: `run: ${run.reason}` };
  const r = run.body;
  if (!r || String(r.id) !== String(runId)) return { ok: false, reason: 'run: not this run' };
  if (String(r.run_attempt) !== '1') return { ok: false, reason: 'run: not attempt 1' };
  if (r.head_sha !== headSha) return { ok: false, reason: 'run: not this head' };
  if (!Number.isInteger(r.check_suite_id)) return { ok: false, reason: 'run: no check suite' };
  const suite = r.check_suite_id;
  const jobs = [];
  let total = null;
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const read = await get(`${apiUrl}/repos/${repository}/check-suites/${suite}/check-runs?filter=all&per_page=100&page=${page}`);
    if (!read.ok) return { ok: false, reason: `check suite: ${read.reason}` };
    const body = read.body;
    if (!body || !Number.isInteger(body.total_count) || !Array.isArray(body.check_runs)) return { ok: false, reason: 'check suite: unexpected shape' };
    if (total === null) total = body.total_count;
    else if (total !== body.total_count) return { ok: false, reason: 'check suite: count changed between pages' };
    for (const c of body.check_runs) {
      if (c?.check_suite?.id !== suite) return { ok: false, reason: 'check suite: a record names another suite' };
      if (c?.app?.slug !== 'github-actions') return { ok: false, reason: 'check suite: a record is not from github-actions' };
      jobs.push({ id: c.id, name: c.name, status: c.status, conclusion: c.conclusion, started_at: c.started_at,
        completed_at: c.completed_at, head_sha: c.head_sha, run_id: r.id, run_attempt: r.run_attempt });
    }
    if (jobs.length > total) return { ok: false, reason: 'check suite: more records than its total' };
    if (jobs.length === total) {
      if (new Set(jobs.map((j) => j.id)).size !== jobs.length) return { ok: false, reason: 'check suite: duplicate ids' };
      return { ok: true, jobs, source: 'check suite' };
    }
    if (body.check_runs.length === 0) return { ok: false, reason: 'check suite: ended before its total' };
  }
  return { ok: false, reason: 'check suite: too many pages' };
}

/**
 * Proof that the fallback works with this job's own token (UPSTREAM_PROVE_SUITE=1). After the wait is ready from the job
 * listing, read this run's check suite once more and require the same verdict and, for every listed job, the same
 * record (name, status, conclusion, head). A refusal (401/403/404, a bound, a different verdict or record) fails the step:
 * a fallback that would not work must not sit unnoticed until the next outage. A 5xx or failed request on all three tries
 * is GitHub being down, not the fallback being wrong: it is reported as unavailable, never as proven, and never fails.
 * LAG. Check runs trail the job listing by seconds (main CI 49372336501: the suite still said build in_progress 6 s after
 * the listing said it succeeded). A suite that is only behind (verdict wait, or a record the listing has completed but the
 * suite has not yet) is re-read on the same three tries, and still behind after the last one is unavailable, never a
 * failure. A failed or blocked verdict, or a completed record that differs, is not lag: it fails at once.
 */
export async function proveSuiteRead({ fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  apiUrl, repository, runId, runAttempt, token, headSha, smokeRequired, policy, listingJobs, tries = 3, pauseMs = 5_000 }) {
  if (String(runAttempt) !== '1') return { state: 'skipped', reason: 'check-suite read is only for attempt 1' };
  if (!Array.isArray(listingJobs) || listingJobs.length === 0) return { state: 'failed', reason: 'no job listing to compare' };
  const transient = (reason) => /(HTTP 5\d\d|request failed: .*)$/.test(reason);
  let outcome;
  for (let i = 1; i <= tries; i += 1) {
    outcome = await compareSuite();
    if (outcome.state !== 'retry') break;
    if (i < tries) await sleep(pauseMs);
  }
  if (outcome.state !== 'retry') return outcome;
  return outcome.lag
    ? { state: 'unavailable', reason: `check suite behind the job listing after ${tries} reads: ${outcome.reason}` }
    : { state: 'unavailable', reason: outcome.reason };

  async function compareSuite() {
    const read = await readSuiteJobs({ fetchImpl, apiUrl, repository, runId, runAttempt, token, headSha });
    if (!read.ok) return transient(read.reason) ? { state: 'retry', reason: read.reason } : { state: 'failed', reason: read.reason };
    // Differences are checked before any lag is accepted, so lag on one record never hides a difference on another:
    // a record the listing has and the suite lacks, or a record completed in both that differs, fails on this read.
    const byId = new Map(read.jobs.map((j) => [String(j.id), j]));
    const behind = [];
    for (const job of listingJobs) {
      const c = byId.get(String(job.id));
      if (!c) return { state: 'failed', reason: `job ${job.name} is not in the check suite` };
      if (job.status !== 'completed') continue;
      if (c.status !== 'completed') { behind.push(`${job.name}: ${c.status}`); continue; }
      for (const key of ['name', 'status', 'conclusion', 'head_sha']) {
        if (c[key] !== job[key]) return { state: 'failed', reason: `job ${job.name}: ${key} differs` };
      }
    }
    const verdict = evaluateUpstream(read.jobs, { runId, runAttempt, headSha, smokeRequired }, policy);
    if (verdict.state === 'wait') return { state: 'retry', lag: true, reason: `verdict wait: ${verdict.reasons.join('; ')}` };
    if (verdict.state !== 'ready') return { state: 'failed', reason: `check suite verdict ${verdict.state}: ${verdict.reasons.join('; ')}` };
    if (behind.length > 0) return { state: 'retry', lag: true, reason: `not yet completed in the suite: ${behind.join('; ')}` };
    return { state: 'proven', reason: `${read.jobs.length} check-suite records, same verdict and records as the job listing` };
  }
}

/** Poll until ready, blocked, or the deadline. Clock, sleep and fetch are injected for tests. */
export async function awaitUpstream({
  fetchImpl = globalThis.fetch, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  apiUrl, repository, runId, runAttempt, token, headSha, smokeRequired,
  deadlineMs = DEFAULT_DEADLINE_MINUTES * 60_000, intervalMs = DEFAULT_INTERVAL_SECONDS * 1000, log = () => {},
  policy = UPSTREAM_POLICY,
}) {
  for (const [key, value] of Object.entries({ apiUrl, repository, runId, runAttempt, token, headSha })) {
    if (!value) return { state: 'blocked', reasons: [`missing ${key}`], polls: 0 };
  }
  const start = now();
  let polls = 0, last = { state: 'wait', reasons: ['no complete listing read yet'], table: [] };
  for (;;) {
    polls += 1;
    let read = await readAttemptJobs({ fetchImpl, apiUrl, repository, runId, runAttempt, token });
    let pause = intervalMs;
    if (!read.ok && FALLBACK_REASON.test(read.reason)) {
      const listing = read.reason;
      read = await readSuiteJobs({ fetchImpl, apiUrl, repository, runId, runAttempt, token, headSha });
      pause = Math.max(pause, FALLBACK_MIN_PAUSE_MS);
      if (!read.ok) read = { ...read, reason: `${listing}; check-suite read: ${read.reason}` };
      else log(`poll ${polls}: job listing ${listing}; read this run's check suite instead`);
    }
    if (read.ok) {
      last = evaluateUpstream(read.jobs, { runId, runAttempt, headSha, smokeRequired }, policy);
      if (last.state !== 'wait') return { ...last, polls, jobs: read.jobs, source: read.source ?? 'job listing' };
    } else {
      last = { state: 'wait', reasons: [`listing not usable: ${read.reason}`], table: last.table };
      if (read.retryAfterMs) pause = Math.max(pause, read.retryAfterMs);
    }
    log(`poll ${polls}: waiting on ${last.reasons.join('; ')}`);
    const left = deadlineMs - (now() - start);
    if (left <= 0) return { state: 'blocked', reasons: ['deadline reached', ...last.reasons], table: last.table, polls };
    await sleep(Math.min(pause, left));
  }
}

async function main() {
  const env = process.env;
  const wait = Object.hasOwn(WAITS, env.UPSTREAM_WAIT || 'full-evidence') ? WAITS[env.UPSTREAM_WAIT || 'full-evidence'] : null;
  if (!wait) { console.log('::error::upstream wait: unknown UPSTREAM_WAIT'); process.exit(1); }
  const deadlineMinutes = Number(env.UPSTREAM_DEADLINE_MINUTES || DEFAULT_DEADLINE_MINUTES);
  const intervalSeconds = Number(env.UPSTREAM_POLL_SECONDS || DEFAULT_INTERVAL_SECONDS);
  if (!(deadlineMinutes > 0 && deadlineMinutes <= 120) || !(intervalSeconds >= 2 && intervalSeconds <= 60)) {
    console.log('::error::upstream wait: deadline or interval out of bounds'); process.exit(1);
  }
  const result = await awaitUpstream({
    apiUrl: env.GITHUB_API_URL || 'https://api.github.com', repository: env.GITHUB_REPOSITORY,
    runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT, token: env.GITHUB_TOKEN,
    headSha: env.EXPECTED_HEAD_SHA, smokeRequired: env.SMOKE_EXPECTED,
    deadlineMs: deadlineMinutes * 60_000, intervalMs: intervalSeconds * 1000, log: (line) => console.log(line),
    policy: wait.policy,
  });
  const lines = (result.table ?? []).map((row) => `| ${row.name} | ${row.status} |`);
  const text = [`Upstream wait: ${result.state} after ${result.polls} poll(s)`, ...result.reasons.map((r) => `- ${r}`)].join('\n');
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(env.GITHUB_STEP_SUMMARY, `## ${wait.title}\n\n${text}\n\n| job | result |\n|---|---|\n${lines.join('\n')}\n`);
  }
  if (result.state !== 'ready') {
    console.log(`::error::${wait.subject} for this run, attempt and head; skipping ${wait.skipping} (${result.reasons[0]})`);
    process.exit(1);
  }
  if (env.UPSTREAM_PROVE_SUITE === '1') {
    const proof = result.source === 'check suite'
      ? { state: 'proven', reason: 'this wait was answered from the check suite itself (job listing unavailable)' }
      : await proveSuiteRead({
        apiUrl: env.GITHUB_API_URL || 'https://api.github.com', repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID,
        runAttempt: env.GITHUB_RUN_ATTEMPT, token: env.GITHUB_TOKEN, headSha: env.EXPECTED_HEAD_SHA,
        smokeRequired: env.SMOKE_EXPECTED, policy: wait.policy, listingJobs: result.jobs,
      });
    const line = `Check-suite fallback with this job's token: ${proof.state} (${proof.reason})`;
    console.log(proof.state === 'failed' ? `::error::${line}` : proof.state === 'unavailable' ? `::warning::${line}` : line);
    if (env.GITHUB_STEP_SUMMARY) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
    }
    if (proof.state === 'failed') process.exit(1);
  }
}

// Entry check on real paths: import.meta.url is URL-encoded, so a raw `file://${argv[1]}` comparison is false from a
// path with a space, %, # or non-ASCII character, and the wait would exit 0 without waiting.
const isEntry = () => Boolean(process.argv[1])
  && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(process.argv[1]));
if (isEntry()) await main();
