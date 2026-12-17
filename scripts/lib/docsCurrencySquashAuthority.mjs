// Authority for carrying the release-docs baseline across ONE owner-approved, verified identical-tree history squash
// (Sam, 2026-12-07; design start: the #1920 manual-squash receipt). Read-only: no ref, tag, protection or comment write.
//
// It answers one question for scripts/check-docs-currency.mjs, and only after the ordinary ancestry check has failed:
// "which approved squash displaced the recorded baseline?" It returns a claim { before, after, parent, tree, source } or
// null. The caller re-proves every structural fact on local Git (verifySquashCarry), so this module only has to prove
// AUTHORITY, from two sources and nothing else:
//   A. The forced push itself (push to main, forced): the trusted #1920 verifier, run from the displaced main's own
//      reviewed bytes (acquireVerifiedSquash), which authenticates the owner's push, the owner's prior exact approval,
//      the identical tree, the tag parent and the prior green CI. Its HOLD is an error, never a pass.
//   B. Any later run (a pull request, a later push, a release): the owner's single exact approval line on #1905
//      (unedited, OWNER association, the owner's account id), naming a squash that is on this mainline, AND that squash
//      commit's own ci.yml push run on main, completed green after the approval, whose exact-head-review-qualification
//      job ran the #1920 verification and uploaded its manual-squash receipt. That run is the durable record that the
//      trusted verifier accepted exactly this squash when it was pushed. If GitHub no longer has that run or its jobs,
//      this answers null and the check fails closed as before: refresh the release docs.
// A commit message, a file in the checkout, a ref or SHA supplied by hand, or an edited or non-owner comment is never
// authority.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Pinned to the #1920 verifier's values (tests/unit/docsCurrencySquashAuthority.test.js checks they still match).
export const REPOSITORY = 'relativityE/speaksharp';
export const REPOSITORY_ID = 1030860260;
export const OWNER_ID = 36959427;
export const APPROVAL_PR = 1905;
const MAIN = 'refs/heads/main';
const API = 'https://api.github.com';
const BASE = `/repos/${REPOSITORY}`;
const SHA = /^(?!0{40}$)[0-9a-f]{40}$/;
const TAG = 'v[0-9]+\\.[0-9]+\\.[0-9]+(?:-[a-z0-9]+(?:[.-][a-z0-9]+)*)?';
export const APPROVAL_LINE = new RegExp(`^APPROVE UNCHANGED-TREE MAIN SQUASH old=([0-9a-f]{40}) new=([0-9a-f]{40}) baseline=refs/tags/(${TAG})@([0-9a-f]{40})$`);
export const AUDIT_JOB = 'exact-head-review-qualification';
export const AUDIT_STEPS = Object.freeze([
  'Verify owner-approved unchanged-tree history rewrite',
  'Upload manual squash verification (not a PR review receipt)',
]);
const time = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) ? Date.parse(v) : Number.NaN);
const positive = (n) => Number.isSafeInteger(n) && n > 0;

/**
 * Owner approval lines on #1905 whose squash could have displaced the baseline: on this mainline, and not already an
 * ancestor of the baseline (an older squash the baseline was recorded after is irrelevant). Pure over the comment list.
 */
export function approvedSquashes(comments, applies) {
  const found = [];
  for (const c of comments) {
    if (c?.user?.type !== 'User' || c.user.id !== OWNER_ID || c.author_association !== 'OWNER') continue;
    if (typeof c.body !== 'string' || /[\r\n]/.test(c.body)) continue;
    const m = APPROVAL_LINE.exec(c.body);
    if (!m || m[1] === m[2] || !SHA.test(m[1]) || !SHA.test(m[2]) || !SHA.test(m[4])) continue;
    // An edited approval is not the approval the verifier read at push time.
    if (!Number.isFinite(time(c.created_at)) || c.updated_at !== c.created_at) continue;
    if (!applies(m[2])) continue;
    found.push({ commentId: c.id, approvedAt: c.created_at, before: m[1], after: m[2], tag: m[3], parent: m[4] });
  }
  return found;
}

/** The newest ci.yml push run on main for `after` must be green, after the approval, with the #1920 audit uploaded. */
export function verifiedAuditRun({ runs, jobsFor, after, approvedAt }) {
  const mine = (Array.isArray(runs) ? runs : []).filter((r) => r?.head_sha === after && r.head_branch === 'main'
    && r.event === 'push' && positive(r.id));
  if (!mine.length) return { ok: false, reason: 'no-push-run-for-squash' };
  const run = mine.sort((a, b) => b.id - a.id)[0];
  if (run.repository?.id !== REPOSITORY_ID || run.head_repository?.id !== REPOSITORY_ID
      || !String(run.path ?? '').startsWith('.github/workflows/ci.yml') || run.status !== 'completed'
      || run.conclusion !== 'success' || !(time(run.created_at) > time(approvedAt)) || !positive(run.run_attempt)) {
    return { ok: false, reason: 'squash-push-run-not-green-after-approval' };
  }
  const jobs = jobsFor(run).filter((j) => j?.name === AUDIT_JOB);
  const [job] = jobs;
  if (jobs.length !== 1 || job.run_id !== run.id || job.head_sha !== after || job.status !== 'completed' || job.conclusion !== 'success') {
    return { ok: false, reason: 'squash-audit-job-unproven' };
  }
  for (const name of AUDIT_STEPS) {
    const steps = (Array.isArray(job.steps) ? job.steps : []).filter((s) => s?.name === name);
    if (steps.length !== 1 || steps[0].status !== 'completed' || steps[0].conclusion !== 'success') {
      return { ok: false, reason: 'squash-audit-step-unproven' };
    }
  }
  return { ok: true, runId: run.id, attempt: run.run_attempt };
}

/** GitHub REST reader on the fixed API host. fetchImpl is only the transport seam for offline tests. */
export function githubReader({ token, fetchImpl = globalThis.fetch }) {
  return async (pathname) => {
    const response = await fetchImpl(API + pathname, {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        ...(token && !/[\r\n]/.test(token) ? { authorization: `Bearer ${token}` } : {}) },
    });
    if (!response.ok || response.redirected) throw new Error(`GitHub read failed: ${pathname}`);
    return response.json();
  };
}

/** Source B: the recorded approval plus the squash push's green verified-squash audit. */
export async function recordedApprovedSquash({ read, applies, treeOf }) {
  const comments = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await read(`${BASE}/issues/${APPROVAL_PR}/comments?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new Error('approval comments unreadable');
    comments.push(...batch);
    if (batch.length < 100) break;
    if (page === 10) throw new Error('approval comments not fully listed');
  }
  const approvals = approvedSquashes(comments, applies);
  if (approvals.length === 0) return null;
  if (approvals.length > 1) throw new Error('more than one approved squash could have displaced the baseline; it is not carried');
  const [approval] = approvals;
  const listing = await read(`${BASE}/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha=${approval.after}&per_page=100`);
  const runs = listing?.workflow_runs;
  if (!Array.isArray(runs) || listing.total_count !== runs.length) throw new Error('squash push runs not fully listed');
  const jobsByRun = new Map();
  const newest = runs.filter((r) => r?.head_sha === approval.after).sort((a, b) => b.id - a.id)[0];
  if (newest && positive(newest.id) && positive(newest.run_attempt)) {
    const r = await read(`${BASE}/actions/runs/${newest.id}/attempts/${newest.run_attempt}/jobs?per_page=100`);
    if (!Array.isArray(r?.jobs) || r.total_count > 100) throw new Error('squash audit jobs not fully listed');
    jobsByRun.set(newest.id, r.jobs);
  }
  const audit = verifiedAuditRun({ runs, jobsFor: (run) => jobsByRun.get(run.id) ?? [], after: approval.after, approvedAt: approval.approvedAt });
  if (!audit.ok) throw new Error(`approved squash ${approval.after} has no verified audit: ${audit.reason}`);
  return { before: approval.before, after: approval.after, parent: approval.parent, tree: treeOf(approval.after),
    source: `owner approval ${approval.commentId}, verified squash audit run ${audit.runId}` };
}

/**
 * The claim for check-docs-currency.mjs, or null when no approved squash is on this mainline.
 * @param {{ root: string, baseline: string, env?: Record<string, string | undefined>, fetchImpl?: typeof fetch }} input
 */
export async function resolveSquashClaim({ root, baseline, env = process.env, fetchImpl = globalThis.fetch }) {
  if (!SHA.test(baseline ?? '')) throw new Error('resolveSquashClaim needs the recorded baseline');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim();
  const ok = (...args) => { try { git(...args); return true; } catch { return false; } };
  const mainline = git('rev-parse', '--verify', 'origin/main^{commit}');
  let claim;
  const event = env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === MAIN && env.GITHUB_EVENT_PATH
    ? JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : null;
  if (event?.forced === true) {
    const { acquireVerifiedSquash } = await import('./ciManualSquashComparison.mjs');
    const verified = await acquireVerifiedSquash(root, env);
    if (!verified) return null;
    claim = { before: verified.beforeSha, after: verified.afterSha, parent: verified.baselineSha, tree: verified.treeSha,
      source: `this forced push, verified by the trusted #1920 verifier (approval ${verified.approvalCommentId})` };
  } else {
    claim = await recordedApprovedSquash({
      read: githubReader({ token: env.GITHUB_TOKEN, fetchImpl }),
      applies: (sha) => ok('cat-file', '-e', `${sha}^{commit}`) && ok('merge-base', '--is-ancestor', sha, mainline)
        && !ok('merge-base', '--is-ancestor', sha, baseline),
      treeOf: (sha) => git('rev-parse', `${sha}^{tree}`),
    });
    if (!claim) return null;
  }
  // The displaced main is no longer reachable from main; fetch that exact object so Git, not GitHub, proves the tree
  // and the squashed range. A public repository serves it without credentials.
  if (!ok('cat-file', '-e', `${claim.before}^{commit}`)) git('fetch', '--no-tags', '--no-write-fetch-head', 'origin', claim.before);
  return claim;
}
