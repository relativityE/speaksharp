// Merge-train pilot planner. Pure: no I/O, no GitHub or git writes, no merge executor.
//
// It answers one question: what would a serial merge train do next? It returns one action for the
// front of the queue. A label is queue metadata, never approval. Approvals are hypothetical inputs
// (approval-record.mjs). Real merges stay with scripts/pre-merge-gate.mjs, unchanged. Branch updates
// are only PLANNED here: a branch update pushed with the workflow's GITHUB_TOKEN does not start new
// `pull_request` runs, so an activated train would need another identity, and proof that the full CI
// lane starts.
import { approvalHold } from './approval-record.mjs';

export const REQUIRED_CHECKS = Object.freeze(['report', 'exact-head-review-qualification', 'merge-qualification']);
export const PILOT_MODE = 'read-only-pilot';

/**
 * Path classes the pilot always HOLDS, whatever an approval record claims.
 * The pilot makes no claim about whether a merge deploys; it simply refuses these classes.
 */
const PROTECTED = Object.freeze([
  [/^\.github\//, 'protected_workflow_or_settings_change'],
  [/^backend\/supabase\/functions\//, 'protected_edge_change'],
  [/^backend\/supabase\/(config\.toml|import_map\.json)$/, 'protected_edge_change'],
  [/^backend\/supabase\/migrations\//, 'protected_migration_change'],
  [/^backend\/supabase\/rollbacks\//, 'protected_migration_change'],
  [/^backend\/supabase\//, 'protected_supabase_change'],
  [/^supabase\//, 'protected_supabase_change'],
  [/^vercel\.json$/, 'protected_deploy_settings_change'],
  [/(^|\/)CODEOWNERS$/, 'protected_workflow_or_settings_change'],
]);

export function protectedReasons(paths) {
  const reasons = new Set();
  for (const path of paths) {
    const hit = PROTECTED.find(([pattern]) => pattern.test(path));
    if (hit) reasons.add(hit[1]);
  }
  return [...reasons].sort();
}

const FAILED = new Set(['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']);

function checkState(checks) {
  const states = REQUIRED_CHECKS.map(name => [name, checks?.[name] ?? 'MISSING']);
  if (states.some(([, s]) => FAILED.has(s))) return { state: 'failed', detail: Object.fromEntries(states) };
  if (states.every(([, s]) => s === 'SUCCESS')) return { state: 'green', detail: Object.fromEntries(states) };
  // Pending, skipped, neutral and missing are not green.
  return { state: 'not_green', detail: Object.fromEntries(states) };
}

/**
 * Behind main: the PR head does not contain the current main tip. GraphQL's baseRefOid already reads the current tip, not the
 * base its checks ran on, so mergeStateStatus BEHIND is the verified signal; a differing baseSha also counts.
 */
const isBehind = (c, mainSha) => c.baseSha !== mainSha || c.mergeStateStatus === 'BEHIND';

/** Reasons that take a PR out of the queue. Order does not matter; every reason is reported. */
function holdReasons(c, { repository, records }) {
  const reasons = [];
  if (c.headRepository !== repository) reasons.push('fork_or_foreign_head');
  if (c.baseRef !== 'main') reasons.push('base_not_main');
  if (c.isDraft) reasons.push('draft');
  if (!Number.isFinite(Date.parse(c.labeledAt))) reasons.push('queue_label_time_unverified');
  if (!c.filesComplete) reasons.push('changed_files_unverified');
  reasons.push(...protectedReasons(c.files ?? []));
  if (!c.threadsComplete) reasons.push('review_threads_unverified');
  else if (c.unresolvedThreads > 0) reasons.push('unresolved_review_threads');
  if (c.mergeStateStatus === 'DIRTY') reasons.push('merge_conflict');
  // A failure on a stale base is recovered by the catch-up (update-branch + fresh CI), so it holds only on a current PR.
  if (checkState(c.checks).state === 'failed' && !isBehind(c, c.mainSha)) reasons.push('required_check_failed');
  const approval = approvalHold(records, { repository, pr: c.number, fingerprint: c.fingerprint });
  if (approval) reasons.push(approval);
  return reasons;
}

/**
 * @param {object} input
 * @param {string} input.repository
 * @param {string} input.mainShaAtStart  main tip read before the candidates
 * @param {string} input.mainShaAtEnd    main tip re-read after the candidates
 * @param {ReadonlyArray<object>} input.candidates  PRs carrying the queue label
 * @param {ReadonlyArray<object>} input.records     hypothetical approval records
 */
export function planTrain({ repository, mainShaAtStart, mainShaAtEnd, candidates, records }) {
  const receipt = {
    mode: PILOT_MODE, approvals: 'hypothetical-not-authenticated', writes: 'none',
    repository, mainSha: mainShaAtStart, front: null, actions: [],
  };
  const at = c => (Number.isFinite(Date.parse(c.labeledAt)) ? Date.parse(c.labeledAt) : Number.POSITIVE_INFINITY);
  const ordered = [...candidates].sort((a, b) => (at(a) - at(b)) || (a.number - b.number));
  // The receipt binds one main SHA. If main moved while we read, nothing in it is current.
  if (mainShaAtStart !== mainShaAtEnd) {
    receipt.actions = ordered.map(c => ({ pr: c.number, action: 'hold', reasons: ['base_moved'] }));
    return receipt;
  }
  for (const raw of ordered) {
    const c = { ...raw, mainSha: mainShaAtStart };
    const reasons = holdReasons(c, { repository, records });
    if (reasons.length) {
      receipt.actions.push({ pr: c.number, action: 'hold', reasons });
      continue;
    }
    if (receipt.front !== null) {
      receipt.actions.push({ pr: c.number, action: 'wait', reasons: ['not_front_of_queue'] });
      continue;
    }
    receipt.front = c.number;
    if (isBehind(c, mainShaAtStart)) {
      receipt.actions.push({ pr: c.number, action: 'update-branch', executed: false,
        reasons: ['behind_main', 'github_token_update_does_not_start_ci'],
        recheckAfterUpdate: ['exact_head', 'approval_fingerprint', 'current_base', 'required_checks'] });
      continue;
    }
    const checks = checkState(c.checks);
    if (checks.state === 'green' && c.mergeStateStatus === 'CLEAN') {
      receipt.actions.push({ pr: c.number, action: 'merge-eligible', executed: false,
        reasons: ['required_checks_green_on_exact_head_and_current_base'], mergeBoundary: 'scripts/pre-merge-gate.mjs',
        checks: checks.detail, headSha: c.headSha, baseSha: c.baseSha });
    } else {
      receipt.actions.push({ pr: c.number, action: 'wait',
        reasons: [checks.state === 'green' ? `merge_state_${String(c.mergeStateStatus).toLowerCase()}` : 'required_checks_not_green'],
        checks: checks.detail });
    }
  }
  return receipt;
}
