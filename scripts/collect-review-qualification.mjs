#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { evaluateReviewQualification, formatReviewQualification, documentationEvidenceAdmission, candidateRecordPaths } from './review-qualification.mjs';
import { createHash } from 'node:crypto';
import { downloadRecord, provenanceProblems } from './save-release-record.mjs';
import { validateReleaseRecordFile } from './lib/releaseRecordFile.mjs';
import { collectCarryForward, carryForwardBound } from './review-carry-forward.mjs';
import { downloadPriorCiOrigin, downloadPriorCiReviewQualification } from './lib/ciBaseOnlyEvidence.mjs';
import { proveNamedDocumentationMergeScope, proveNamedDocumentationMergedPush, readNamedDocumentationCiCheckout } from './lib/namedDocumentationMergeScope.mjs';


const CODEX_LOGINS = new Set(['chatgpt-codex-connector', 'chatgpt-codex-connector[bot]']);
/**
 * #1430 P1 — ONLY P0/P1 BLOCKS. P2 IS COUNTED AND REPORTED, NEVER BLOCKING.
 *
 * This matched `P[012]`, so a single P2 — hardening, a nit, a suggestion — disqualified the head and
 * failed the merge gate. That contradicts the standing closure rule, under which P2 and below route to
 * the hardening ledger and do not hold a release. A gate that blocks on advisory findings trains people
 * to bypass it, which costs more than the findings are worth.
 *
 * P2s are still surfaced on the receipt so nothing is hidden by being non-blocking.
 */
const RELEASE_FINDING = /P[01]\s+Badge|\bP[01]\b/i;
const ADVISORY_FINDING = /P2\s+Badge|\bP2\b/i;

function isCodex(login) {
  return CODEX_LOGINS.has(String(login ?? '').toLowerCase());
}

function commentNamesHead(comment, head) {
  const named = /Reviewed commit:\*\*\s*`([0-9a-f]{7,40})`/i.exec(comment?.body ?? '');
  if (!named) return false;
  const shortSha = named[1].toLowerCase();
  return shortSha.length >= 7 && head.startsWith(shortSha);
}

/**
 * #1438 PM DECISION `5639300027` (bounded option C) — EXACT-HEAD CODEX COMPLETION, FROM IMMUTABLE OR SYSTEM
 * IDENTITY ONLY.
 *
 * Each earlier step was a reproduced bypass, so the history stays here:
 *
 *   #1430 — Codex's clean result is an issue COMMENT, not a review object, so reading reviews alone could
 *           never qualify a clean head. The comment surface was admitted, by trusted author and footer.
 *   `3991388531` — the 10-character `Reviewed commit` footer bound by prefix; a ground collision reused it.
 *   `3992215898` — GitHub abbreviation resolution plus branch-move chronology; a race and a GC beat both.
 *   `3992367735` — any full SHA in the body; the requester can make Codex echo a collider's SHA in prose.
 *   `3992467525` — the designated `Reviewed commit` field; the requester can steer that generated text too.
 *
 * GitHub attaches no commit to an issue comment, and whatever the generated body says, the review requester
 * can influence. Comment TEXT is therefore never identity. Exact-head completion binds only through:
 *
 *   1. a review object, whose full `commit.oid` GitHub itself records (the caller's review path); or
 *   2. Codex's review-summary SYSTEM METADATA: the structured `codex-security-review:v1` block Codex writes
 *      into its own summary comment, naming the full 40-character head, `status: "completed"`, and this
 *      repository and pull request wherever it names them.
 *
 * Everything else fails closed: no Codex-authored summary; a missing, malformed or duplicated block; another
 * head, repository or PR; any status but completed; or a review the summary still shows running. The
 * abbreviated code-review table row, prose and markers are never identity, and a human-authored copy is
 * never read.
 *
 * COMPLETION ONLY. This never clears, hides or overrides a finding. The caller still scans every result
 * surface, and any current-head P0/P1 or incomplete read holds whatever this returns.
 */
const SUMMARY_MARKER = '<!-- codex-pull-request-review-summary -->';
const SUMMARY_METADATA = /<!--\s*codex-security-review:v1\s+(\{[^]*?\})\s*-->/g;

/**
 * #1438 Codex P1s `3992603040` + `3992907765` (PM DECISION `5639821873`, PM RETURN `5639978861`) — BOTH AUTOMATIC
 * REVIEWS MUST HAVE COMPLETED FOR THIS HEAD'S READY TRIGGER, BY GITHUB'S OWN LIFECYCLE RECORD.
 *
 * `codex-security-review:v1` names the SECURITY review's full head. A failed or cancelled code review left no
 * `**Running**` (`3992603040`), and a Completed Code Review row left over from head A sat beside security metadata
 * for head B and qualified B with no code review of B (`3992907765`). Codex writes no structured code-review
 * metadata, so the binding comes from GitHub's lifecycle record, not from generated text:
 *
 *   exactly one canonical Code Review row and one Security Review row, each `✅ **Completed**` with a readable
 *   completion time, a display commit that prefixes the metadata head, and trigger `Draft marked ready`;
 *   the latest GitHub `ReadyForReviewEvent`, which both rows must have completed after; and
 *   the branch activity log (full SHAs): the head was already the branch head when Ready occurred, the branch
 *   has not moved since — away-and-back and a re-push included — and no other commit the branch ever pointed at
 *   shares either row's display commit (`3993098954`). A branch deletion (merge cleanup) is not a move.
 *
 * Manual-request completions never use this fallback. Missing, truncated, ambiguous or unreadable evidence holds.
 * Identity still comes only from the metadata head; the rows and the lifecycle record can only refuse.
 */
const READY_TRIGGER = 'Draft marked ready';
const COMPLETED_STATUS = /^✅ \*\*Completed\*\* <relative-time datetime="([^"]+)">[^<]*<\/relative-time>$/;

function completedReviewRow(body, keyword, label, { anyTrigger = false } = {}) {
  const rows = body.split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|') && line.includes(keyword));
  if (rows.length !== 1) return null;
  const cells = rows[0].split('|').slice(1, -1).map((cell) => cell.trim());
  if (cells.length !== 4 || cells[0] !== label || (anyTrigger ? !cells[3] : cells[3] !== READY_TRIGGER)) return null;
  const status = COMPLETED_STATUS.exec(cells[1]);
  const commit = /^`([0-9a-f]{7,40})`$/.exec(cells[2]);
  const completedAt = status ? Date.parse(status[1]) : Number.NaN;
  if (!Number.isFinite(completedAt) || !commit) return null;
  return { completedAt, commit: commit[1], trigger: cells[3] };
}

function automaticReviewsBindHead({ body, pullRequest, head, historical = false }) {
  const code = completedReviewRow(body, 'Code Review', '📝 **Code Review**');
  const security = completedReviewRow(body, 'Security Review', '🔒 **Security Review**');
  if (!code || !security || !head.startsWith(code.commit) || !head.startsWith(security.commit)) return false;

  const readyEvents = pullRequest?.timelineItems?.nodes;
  if (!Array.isArray(readyEvents) || readyEvents.length === 0) return false;
  const readyTimes = readyEvents.map((event) => Date.parse(String(event?.createdAt ?? '')));
  if (readyTimes.some((time) => !Number.isFinite(time))) return false;
  const readyAt = Math.max(...readyTimes);
  if (!(code.completedAt > readyAt && security.completedAt > readyAt)) return false;

  const history = pullRequest?.headRefHistory;
  if (history?.complete !== true || !Array.isArray(history.moves) || history.moves.length === 0) return false;
  const moves = history.moves.map((move) => ({
    after: String(move?.after ?? '').toLowerCase(),
    at: Date.parse(String(move?.timestamp ?? '')),
  }));
  // #1438 Codex security P1 `3993098954` — A DISPLAY COMMIT NAMES THE HEAD ONLY WHEN NO OTHER BRANCH COMMIT SHARES IT.
  // Codex reviews only commits the branch pointed at, so a prefix unique across the complete history cannot be another
  // run's row; a shared one (A's in-flight review completing after colliding B's Ready) holds.
  const namesOnlyHead = (prefix) => moves.every((move) => move.after === head || !move.after.startsWith(prefix));
  if (!namesOnlyHead(code.commit) || !namesOnlyHead(security.commit)) return false;
  // #1438 Codex P1 `3993066903` (PM RETURN `5640173238`) — AT OR AFTER. GitHub's activity and Ready times share a
  // one-second granularity, so a move in the Ready second cannot be shown to precede Ready: it holds like a later one.
  const reviewCompletedAt = Math.max(code.completedAt, security.completedAt);
  if (pullRequest?.number === 2141 && pullRequest?.state === 'MERGED'
      && pullRequest?.baseRepository?.nameWithOwner === 'relativityE/speaksharp'
      && !(reviewCompletedAt <= Date.parse(pullRequest.documentationEvidence?.mergedAt))) return false;
  if (moves.some((move) => !Number.isFinite(move.at)
    || (move.at >= readyAt && (!historical || move.at <= reviewCompletedAt)))) return false;
  const beforeReady = moves.filter((move) => move.at < readyAt);
  const lastMoveAt = Math.max(...beforeReady.map((move) => move.at));
  const headsAtReady = new Set(beforeReady.filter((move) => move.at === lastMoveAt).map((move) => move.after));
  return headsAtReady.size === 1 && headsAtReady.has(head);
}

/**
 * Process item 6 — REVIEW ONCE, WHATEVER TRIGGERED IT. Codex's trusted `codex-review-state:v1` block names the FULL
 * commit SHA of BOTH the Code and the Security review. When exactly one such block marks both `completed` at this exact
 * head, with no unresolved Code findings (`false`, never `null`) and Security not reporting unresolved findings, the
 * reviews are bound to the head with no Ready event and no Draft→Ready toggle. The displayed short SHA and the trigger
 * text never identify. A present block that does not bind refuses; only a receipt with NO block uses the older Ready path.
 */
const REVIEW_STATE = /<!--\s*codex-review-state:v1\s+(\{[^]*?\})\s*-->/g;
const FULL_HEAD = /^[0-9a-f]{40}$/;
// Presence is detected from the bare marker, independently of the JSON pattern, so a present but malformed block
// (no braces, no closing delimiter, outside a comment) refuses instead of falling back to the Ready path.
const REVIEW_STATE_MARKER = /codex-review-state:v1/g;
const hasReviewStateMarker = (body) => [...body.matchAll(REVIEW_STATE_MARKER)].length > 0;
function reviewStateBindsHead(body, head) {
  const blocks = [...body.matchAll(REVIEW_STATE)];
  if (blocks.length !== 1 || [...body.matchAll(REVIEW_STATE_MARKER)].length !== 1 || !FULL_HEAD.test(head)) return false;
  let state;
  try { state = JSON.parse(blocks[0][1]); } catch { return false; }
  const code = state?.code_review, security = state?.security_review;
  return code?.status === 'completed' && code.commit_sha === head && code.has_unresolved_findings === false
    && security?.status === 'completed' && security.commit_sha === head
    && (security.has_unresolved_findings === null || security.has_unresolved_findings === false);
}

function findTrustedCompletionMetadata({ pullRequest, head, historical }) {
  const blocks = (pullRequest?.comments?.nodes ?? [])
    .filter((comment) => isCodex(comment?.author?.login))
    .flatMap((comment) => [...String(comment?.body ?? '').matchAll(SUMMARY_METADATA)]
      .map((match) => ({ comment, raw: match[1] })));
  if (blocks.length !== 1) return null;
  const [{ comment, raw }] = blocks;
  const body = String(comment?.body ?? '');
  if (!body.includes(SUMMARY_MARKER)) return null;
  // A review the summary still shows running has not completed, whatever the metadata block says.
  if (/\*\*Running\*\*/.test(body)) return null;
  // #1438 Codex P1s `3992603040` + `3992907765` — both automatic reviews must have completed for THIS head's Ready
  // trigger, bound through GitHub's lifecycle record. See `automaticReviewsBindHead`.
  // A review-state block, when present, alone decides; only an older receipt without one uses the Ready path.
  const hasReviewState = hasReviewStateMarker(body);
  if (hasReviewState ? !reviewStateBindsHead(body, head) : !automaticReviewsBindHead({ body, pullRequest, head, historical })) {
    return null;
  }
  let metadata;
  try {
    metadata = JSON.parse(raw);
  } catch {
    return null;
  }
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  if (typeof metadata.headSha !== 'string' || !/^[0-9a-f]{40}$/.test(metadata.headSha) || metadata.headSha !== head) {
    return null;
  }
  if (metadata.status !== 'completed') return null;
  if ('repository' in metadata && metadata.repository !== pullRequest?.baseRepository?.nameWithOwner) return null;
  if ('pullRequestNumber' in metadata && metadata.pullRequestNumber !== pullRequest?.number) return null;
  return comment;
}

/**
 * #1430 fix-forward, Codex P1 `3991388525` — RESOLVING A SAME-HEAD BLOCKER IS NOT A RE-REVIEW.
 *
 * Only `isResolved === false` threads counted, so resolving an exact-head P0/P1 — which the PR author can do
 * — removed it from the receipt with nobody having reviewed the fix. A same-head release finding blocks
 * whether its thread is open or resolved.
 *
 * It first cleared on a later clean Codex COMMENT. Under PM DECISION `5639300027` no comment text binds a
 * commit and completion metadata may never clear a finding, so the one remaining clearing surface is an
 * AUTHORIZED DISMISSAL: the finding's review was DISMISSED and its thread is resolved. A fix normally lands on
 * a new head, where findings made at earlier heads are historical and are not counted by the caller at all.
 */
function releaseFindingStillBlocks({ thread, comment }) {
  if (thread?.isResolved !== true) return true;
  return comment?.pullRequestReview?.state !== 'DISMISSED';
}

/**
 * #1432 PM RETURN `5652158578` — AN OWNER-AUTHORIZED P2 DISPOSITION IS THE ONLY OTHER SAME-HEAD CLEARING SURFACE.
 *
 * GitHub refuses to dismiss a `COMMENTED` review ("Can not dismiss a commented pull request review"), and Codex
 * files its inline findings inside `COMMENTED` reviews. An exact-head P1 that the PM reclassified as P2 and
 * transferred to the hardening ledger therefore had no reachable way to stop blocking a truthful qualification.
 *
 * The disposition is narrow and machine-readable. It lives in the finding's OWN resolved thread, is written by the
 * repository OWNER (GitHub's `authorAssociation`, not a login string), and is exactly one marker
 *   <!-- speaksharp-review-disposition:v1 {"head":"<40 hex>","findingCommentId":<id>,"classification":"P2","transferTarget":"#1491"} -->
 * naming this full head, this finding comment, `P2` and an allowed transfer target. It moves the finding to the
 * advisory count and nothing else: it cannot classify P0/P1 and cannot claim a fix — a fix still needs a
 * replacement head and a fresh review. Top-level or free-form text, a stale head, another finding, a non-owner, an
 * open thread, a missing or unknown transfer target, a malformed marker, or a duplicate or conflicting marker all
 * leave the finding blocking. A thread holding more than one exact-head release finding is never disposed of by one
 * marker.
 */
export const REVIEW_DISPOSITION_MARKER = 'speaksharp-review-disposition:v1';
const REVIEW_DISPOSITION = /<!--\s*speaksharp-review-disposition:v1\s+(\{[^{}]*\})\s*-->/g;
const REVIEW_DISPOSITION_KEYS = Object.freeze(['classification', 'findingCommentId', 'head', 'transferTarget']);
// #1399 is the historical hardening ledger (kept so earlier receipts still verify); #1491 is the PO's current catch-all
// for deferred findings (PO/PM review protocol, 2026-09-24). No other target is accepted.
export const P2_TRANSFER_TARGETS = Object.freeze(['#1399', '#1491']);

export function authorizedP2Disposition({ thread, finding, head }) {
  if (thread?.isResolved !== true || !/^[0-9a-f]{40}$/.test(head ?? '') || !Number.isInteger(finding?.databaseId)) return false;
  const comments = thread?.comments?.nodes ?? [];
  const mentions = comments.reduce((count, comment) => count + String(comment?.body ?? '').split(REVIEW_DISPOSITION_MARKER).length - 1, 0);
  const markers = comments.flatMap((comment) =>
    [...String(comment?.body ?? '').matchAll(REVIEW_DISPOSITION)].map((match) => ({ comment, raw: match[1] })));
  // Exactly one well-formed marker and no other mention: a duplicate, a malformed copy or a conflicting marker holds.
  if (mentions !== 1 || markers.length !== 1) return false;
  const [{ comment, raw }] = markers;
  if (comment?.authorAssociation !== 'OWNER' || isCodex(comment?.author?.login)) return false;
  let value;
  try { value = JSON.parse(raw); } catch { return false; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (Object.keys(value).sort().join(',') !== REVIEW_DISPOSITION_KEYS.join(',')) return false;
  return value.head === head
    && value.findingCommentId === finding.databaseId
    && value.classification === 'P2'
    && P2_TRANSFER_TARGETS.includes(value.transferTarget);
}

function buildExactReviewReceipt({ pullRequest, expectedHeadSha, historical = false }) {
  const head = pullRequest?.headRefOid?.toLowerCase?.() ?? '';
  const expected = expectedHeadSha?.toLowerCase?.() ?? '';
  const reasons = [];
  if (head !== expected) reasons.push('github_pr_head_is_not_workflow_head');
  if (pullRequest?.files?.pageInfo?.hasNextPage) reasons.push('changed_files_incomplete');
  if (pullRequest?.reviews?.pageInfo?.hasPreviousPage) reasons.push('review_history_incomplete');
  if (pullRequest?.reviewThreads?.pageInfo?.hasNextPage) reasons.push('review_threads_incomplete');
  if ((pullRequest?.reviewThreads?.nodes ?? []).some((thread) => thread?.comments?.pageInfo?.hasPreviousPage)) {
    reasons.push('review_thread_comments_incomplete');
  }
  // The issue-comment surface is load-bearing: it carries the completion metadata and finding comments, so an
  // incomplete read of it is incomplete evidence. A truncated page could hide the summary, a duplicate block,
  // or a later finding-bearing comment.
  if (pullRequest?.comments?.pageInfo?.hasPreviousPage) reasons.push('issue_comments_incomplete');

  const reviews = (pullRequest?.reviews?.nodes ?? [])
    .filter((review) => isCodex(review?.author?.login) && review?.state !== 'DISMISSED' && review?.commit?.oid?.toLowerCase?.() === head)
    .sort((a, b) => String(a.submittedAt).localeCompare(String(b.submittedAt)));
  const latest = reviews.at(-1);
  // Only consulted when no review object exists at this head: a review that reported findings must never be
  // masked by summary metadata, which establishes completion and nothing else.
  const needsBothAutomaticReviews = pullRequest?.number === 2141
    && pullRequest?.baseRepository?.nameWithOwner === 'relativityE/speaksharp'
    && (pullRequest?.state === 'OPEN' || pullRequest?.state === 'MERGED');
  const completion = !latest || needsBothAutomaticReviews ? findTrustedCompletionMetadata({ pullRequest, head, historical }) : null;
  if (needsBothAutomaticReviews && !completion) reasons.push('named_documentation_automatic_reviews_unverified');
  const threadFindings = [];
  const p2DispositionFindingIds = [];
  for (const thread of pullRequest?.reviewThreads?.nodes ?? []) {
    const blocking = (thread?.comments?.nodes ?? []).filter((comment) =>
      isCodex(comment?.author?.login)
      && (comment?.pullRequestReview?.commit?.oid ?? comment?.originalCommit?.oid ?? comment?.commit?.oid)?.toLowerCase?.() === head
      && RELEASE_FINDING.test(comment?.body ?? '')
      && releaseFindingStillBlocks({ thread, comment }));
    if (blocking.length === 0) continue;
    if (blocking.length === 1 && authorizedP2Disposition({ thread, finding: blocking[0], head })) {
      p2DispositionFindingIds.push(blocking[0].databaseId);
    } else {
      threadFindings.push(thread);
    }
  }
  const reviewBodyFindings = reviews.filter((review) => RELEASE_FINDING.test(review?.body ?? ''));
  const blockingReviews = reviews.filter((review) => review?.state === 'CHANGES_REQUESTED');
  const issueCommentFindings = (pullRequest?.comments?.nodes ?? []).filter((comment) =>
    isCodex(comment?.author?.login)
    && commentNamesHead(comment, head)
    && RELEASE_FINDING.test(comment?.body ?? ''));
  const findingCount = threadFindings.length + reviewBodyFindings.length + blockingReviews.length
    + issueCommentFindings.length;
  // Counted for the receipt only — never added to `findingCount`, which is what gates qualification.
  const advisoryCount = (pullRequest?.reviewThreads?.nodes ?? []).filter((thread) =>
    thread?.isResolved === false
    && (thread?.comments?.nodes ?? []).some((comment) =>
      isCodex(comment?.author?.login)
      && (comment?.pullRequestReview?.commit?.oid ?? comment?.originalCommit?.oid ?? comment?.commit?.oid)?.toLowerCase?.() === head
      && ADVISORY_FINDING.test(comment?.body ?? ''))).length
    + (pullRequest?.comments?.nodes ?? []).filter((comment) =>
      isCodex(comment?.author?.login)
      && commentNamesHead(comment, head)
      && ADVISORY_FINDING.test(comment?.body ?? '')).length
    + p2DispositionFindingIds.length;

  const evaluated = evaluateReviewQualification({
    repository: pullRequest?.baseRepository?.nameWithOwner,
    pullRequestNumber: pullRequest?.number,
    baseSha: pullRequest?.baseRefOid,
    documentationEvidence: pullRequest?.documentationEvidence,
    candidateRecordEvidence: pullRequest?.candidateRecordEvidence,
    currentSha: head,
    // #1430 P1 — stamped so a merge decision can require a receipt produced immediately beforehand.
    // A thread reopened after this moment makes this receipt stale, which is how the reopen gap is
    // closed without a webhook.
    generatedAt: new Date().toISOString(),
    reviewedSha: latest?.commit?.oid ?? (completion ? head : undefined),
    reviewStatus: latest && blockingReviews.length === 0 ? 'completed'
      : latest ? 'changes_requested'
        : completion ? 'completed'
          : 'missing',
    findingCount,
    changedFiles: reviewScopePaths(pullRequest?.files),
  });
  return {
    ...evaluated,
    qualified: evaluated.qualified && reasons.length === 0,
    reasons: [...reasons, ...evaluated.reasons],
    pullRequestNumber: pullRequest?.number ?? null,
    /**
     * #1430 P1s `3986417417` + `3986417422` — WHAT THIS EVIDENCE IS ABOUT, AS GITHUB REPORTS IT.
     *
     * Head and PR number alone let a receipt authorize a merge in another repository, or onto a base that
     * advanced after review. Both are recorded from the live read, never from an input, so the merge
     * boundary can require the repository and base the merge was authorized for.
     */
    repository: pullRequest?.baseRepository?.nameWithOwner ?? null,
    baseSha: pullRequest?.baseRefOid?.toLowerCase?.() ?? null,
    reviewSubmittedAt: latest?.submittedAt ?? completion?.createdAt ?? null,
    /** Which surface established exact-head completion: a review object, or Codex's summary system metadata. */
    reviewEvidence: latest ? 'review_object' : completion ? 'codex_summary_metadata' : null,
    /** Open P2 findings at this head. Reported for the ledger; deliberately not blocking. */
    advisoryFindingCount: advisoryCount,
    /** #1432 PM RETURN `5652158578` — exact-head release findings the owner disposed of as P2 (counted as advisory). */
    p2DispositionFindingIds,
  };
}

function missingReviewOnly(exact) {
  // No other defect can be hidden by carried review. In particular, a finding,
  // ambiguous/incomplete history, or a workflow/head mismatch stays a hold.
  return exact.reviewStatus === 'missing' && exact.findingCount === 0
    && exact.reasons.length === 2 && exact.reasons.includes('reviewed_sha_missing_or_invalid')
    && exact.reasons.includes('review_not_completed:missing');
}

function originalReviewOf(pullRequest, reviewedSha) {
  if ((pullRequest.reviews?.nodes ?? []).some(review => isCodex(review?.author?.login)
    && review?.commit?.oid?.toLowerCase?.() === reviewedSha && review.state === 'DISMISSED')) return null;
  const original = buildExactReviewReceipt({
    pullRequest: { ...pullRequest, headRefOid: reviewedSha },
    expectedHeadSha: reviewedSha,
    historical: true,
  });
  return original.qualified && original.reviewEvidence === 'codex_summary_metadata' ? original : null;
}

export function historicalReview(pullRequest) {
  const summary = (pullRequest?.comments?.nodes ?? []).filter(c => isCodex(c?.author?.login)
    && String(c?.body ?? '').includes(SUMMARY_MARKER));
  if (summary.length !== 1) return null;
  const body = summary[0].body, matches = [...body.matchAll(SUMMARY_METADATA)];
  if (matches.length !== 1) return null;
  let reviewedSha;
  try { reviewedSha = JSON.parse(matches[0][1])?.headSha; } catch { return null; }
  if (!/^[a-f0-9]{40}$/.test(reviewedSha ?? '') || reviewedSha === pullRequest.headRefOid
    || !originalReviewOf(pullRequest, reviewedSha)) return null;
  const code = completedReviewRow(body, 'Code Review', '📝 **Code Review**', { anyTrigger: true });
  const security = completedReviewRow(body, 'Security Review', '🔒 **Security Review**', { anyTrigger: true });
  if (!code || !security) return null;
  const completedAt = Math.max(code.completedAt, security.completedAt);
  // Older Ready-path receipt (no review-state block): originalReviewOf verified this Ready event predates both reviews.
  if (!hasReviewStateMarker(body)) {
    if (code.trigger !== READY_TRIGGER || security.trigger !== READY_TRIGGER) return null;
    return { reviewedSha, readyAt: Math.max(...pullRequest.timelineItems.nodes.map(event => Date.parse(event.createdAt))), completedAt };
  }
  // Review-state path (any trigger): the window starts when reviewedSha last became the branch head before either
  // review completed — never later than the real review start, whatever triggered it.
  const firstCompletedAt = Math.min(code.completedAt, security.completedAt);
  const pushes = (pullRequest.headRefHistory?.moves ?? []).map(move => ({ after: String(move?.after ?? '').toLowerCase(),
    at: Date.parse(String(move?.timestamp ?? '')) })).filter(move => move.after === reviewedSha && move.at < firstCompletedAt);
  if (!pushes.length) return null;
  return { reviewedSha, readyAt: Math.max(...pushes.map(move => move.at)), completedAt };
}

export function buildReviewReceipt({ pullRequest, expectedHeadSha }) {
  const exact = buildExactReviewReceipt({ pullRequest, expectedHeadSha });
  const proof = pullRequest?.reviewCarryForward;
  if (!proof || !missingReviewOnly(exact)) return exact;
  const { reviewedSha } = proof;
  const original = originalReviewOf(pullRequest, reviewedSha);
  if (!original) return exact;
  const carried = { ...exact, qualified: true, reasons: [], reviewedSha,
    reviewStatus: original.reviewStatus, reviewSubmittedAt: original.reviewSubmittedAt,
    advisoryFindingCount: original.advisoryFindingCount + exact.advisoryFindingCount,
    p2DispositionFindingIds: original.p2DispositionFindingIds,
    reviewEvidence: 'identical_patch', reviewCarryForward: proof };
  return carryForwardBound(carried) ? carried : exact;
}

export function reviewThreadResolutionIsEnforced({ branchProtection, branchRules, branchRulesets }) {
  const bypassAllowances = branchProtection?.required_pull_request_reviews?.bypass_pull_request_allowances;
  const legacyHasBypass = ['users', 'teams', 'apps'].some((key) =>
    Array.isArray(bypassAllowances?.[key]) && bypassAllowances[key].length > 0);
  const legacyEnforced = branchProtection?.required_conversation_resolution?.enabled === true
    && branchProtection?.enforce_admins?.enabled === true
    && !legacyHasBypass;
  if (legacyEnforced) return true;

  const detailedRulesets = Array.isArray(branchRulesets) ? branchRulesets : [];
  return Array.isArray(branchRules) && branchRules.some((rule) => {
    if (rule?.type !== 'pull_request' || rule?.parameters?.required_review_thread_resolution !== true) {
      return false;
    }
    const ruleset = detailedRulesets.find((candidate) => candidate?.id === rule?.ruleset_id);
    return ruleset?.enforcement === 'active'
      && Array.isArray(ruleset?.bypass_actors)
      && ruleset.bypass_actors.length === 0;
  });
}

async function githubRequest(path, token, init = {}) {
  const response = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...init.headers,
    },
  });
  if (!response.ok) throw new Error(`github_api_${response.status}`);
  return response.json();
}

/**
 * #1430 P1 — "COULD NOT READ" IS NOT "NOT CONFIGURED".
 *
 * Branch protection and rulesets need admin scope. `github.token` does not carry it, so these reads
 * return 401/403/404 and this returned `null` — which the caller then reported as
 * `review_thread_resolution_not_enforced_at_merge`, a definite statement that the repository does NOT
 * enforce review-thread resolution. The gate was asserting a fact it had no ability to observe, on a
 * repository where the enforcement may well be configured.
 *
 * The three outcomes are now distinct: readable and enforced, readable and not enforced, and
 * UNREADABLE. Only the middle one is a finding about the repository.
 */
const UNREADABLE = Symbol('unreadable');

async function optionalGithubRequest(path, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  // 401 is included deliberately: an invalid or expired credential is the same epistemic state as an
  // unauthorised one — we cannot see the setting — and it must not be reported as its absence.
  if (response.status === 401 || response.status === 403 || response.status === 404) return UNREADABLE;
  if (!response.ok) throw new Error(`github_api_${response.status}`);
  return response.json();
}

/**
 * Returns `true`, `false`, or `'unverified'` — never conflating the last two.
 *
 * If BOTH admin surfaces are unreadable we know nothing and say so. If either is readable, the
 * enforcement question can be answered from what we could see.
 */
export { normaliseRef, resolveQualificationTarget };

export async function readReviewThreadResolutionEnforcement({ repository, branch, token }) {
  const encodedBranch = encodeURIComponent(branch);
  const [rawProtection, rawRules] = await Promise.all([
    optionalGithubRequest(`/repos/${repository}/branches/${encodedBranch}/protection`, token),
    optionalGithubRequest(`/repos/${repository}/rules/branches/${encodedBranch}?per_page=100`, token),
  ]);
  /**
   * #1430 P1 — ONE UNREADABLE SURFACE IS STILL BLINDNESS.
   *
   * My first version reported `unverified` only when BOTH surfaces were unreadable. Exact-head CI
   * disproved it: `/rules/branches/main` is readable and returns an empty list, while
   * `/branches/main/protection` needs admin scope and is not. Treating the readable half as the whole
   * answer concluded "not enforced" from a list that cannot see legacy branch protection at all — the
   * same false claim in a narrower disguise.
   *
   * Enforcement can be established by EITHER surface, so a definite `false` requires having read BOTH.
   * If either is unreadable and what we could read does not positively establish enforcement, the
   * honest answer is that we do not know.
   */
  const branchProtection = rawProtection === UNREADABLE ? null : rawProtection;
  const branchRules = rawRules === UNREADABLE ? null : rawRules;
  const anyUnreadable = rawProtection === UNREADABLE || rawRules === UNREADABLE;
  const rulesetIds = Array.isArray(branchRules)
    ? [...new Set(branchRules
      .filter((rule) => rule?.type === 'pull_request'
        && rule?.parameters?.required_review_thread_resolution === true
        && Number.isInteger(rule?.ruleset_id))
      .map((rule) => rule.ruleset_id))]
    : [];
  const rawRulesets = await Promise.all(rulesetIds.map((rulesetId) =>
    optionalGithubRequest(`/repos/${repository}/rulesets/${rulesetId}?includes_parents=true`, token)));
  const branchRulesets = rawRulesets.filter((ruleset) => ruleset !== UNREADABLE);
  /*
   * #1430 P1 — AN UNREADABLE RULESET DETAIL IS ALSO BLINDNESS.
   *
   * A referenced ruleset whose detail could not be read was filtered out here and then evaluated as
   * absent, so a rule that DOES require review-thread resolution could be dropped and the answer come
   * back `false`. Any unreadable relevant surface — protection, the rules list, or a referenced
   * ruleset — means we cannot conclude absence.
   */
  const anyRulesetUnreadable = rawRulesets.some((ruleset) => ruleset === UNREADABLE);
  const enforced = reviewThreadResolutionIsEnforced({ branchProtection, branchRules, branchRulesets });
  // A positive finding stands on what we could read. A negative one requires having read everything.
  if (enforced) return true;
  return (anyUnreadable || anyRulesetUnreadable) ? 'unverified' : false;
}

/**
 * #1430 P1 — A PUSH MUST CARRY VERIFIABLE REVIEW AUTHORITY, OR HOLD.
 *
 * `review-qualification` used to skip every `push`, and `merge-qualification` dropped it from its
 * required set on a post-merge push — so a commit that reached `main` directly was reported release-
 * qualified having had no review authority examined at all. `main` is where the release is cut from,
 * which makes it the one ref where that matters most.
 *
 * The push lane cannot reuse the PR rule: after a squash the pushed SHA is a merge commit and no OPEN
 * pull request has it as a head. So the push lane resolves the MERGED pull request associated with the
 * pushed commit and qualifies the SHA that pull request was actually reviewed at.
 *
 * FAIL CLOSED IN EVERY DIRECTION. Zero associated merged PRs is a direct push and holds. More than one
 * is ambiguous authority and holds. An unreadable head SHA holds. None of these degrade to a pass, and
 * the reason names which one it was.
 *
 * Returns the pull request to read AND the SHA whose review authority governs, because on a push those
 * are different commits and conflating them would qualify a merge commit nobody reviewed.
 */
async function resolveQualificationTarget({
  repository, expectedHeadSha, token, explicitNumber, eventName, baseRef,
}) {
  if (/^[1-9]\d*$/.test(explicitNumber ?? '')) {
    return { number: Number(explicitNumber), reviewedSha: expectedHeadSha };
  }
  const candidates = await githubRequest(`/repos/${repository}/commits/${expectedHeadSha}/pulls`, token);
  const sha = expectedHeadSha.toLowerCase();

  /*
   * THE PUSH LANE IS DECIDED FIRST, AND NEVER FALLS BACK TO THE PR RULE.
   *
   * Codex P1 at `763e644c90`, and it was right on two counts. My first version tried the open-PR rule
   * before the push rule, so a push whose tip was ALSO an open PR head returned through the PR branch
   * and never reached the merged-PR requirement — which is the realistic bypass, not the exotic one:
   * push a reviewed PR head straight to `main` and it qualified. It also matched merged PRs on
   * `head.sha` and never checked `baseRefName`, so a commit merged into some OTHER branch qualified
   * against `main`.
   *
   * Both routes closed by requiring, for a push, exactly one merged pull request whose MERGE COMMIT is
   * the pushed SHA and whose BASE is the pushed ref. A reviewed head pushed directly is not a merge
   * commit of anything, so it holds; a PR merged elsewhere fails the base comparison, so it holds.
   */
  if (eventName === 'push') {
    const base = normaliseRef(baseRef);
    if (!base) throw new Error('push_base_ref_unreadable');
    const merged = candidates.filter((pull) => Boolean(pull.merged_at)
      && pull.merge_commit_sha?.toLowerCase() === sha
      && normaliseRef(pull.base?.ref) === base);
    if (merged.length !== 1) throw new Error(`push_without_verifiable_merge_into_base:${merged.length}`);
    const reviewedSha = (merged[0].head?.sha ?? '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(reviewedSha)) throw new Error('push_associated_pr_head_sha_unreadable');
    return { number: merged[0].number, reviewedSha };
  }

  const open = candidates.filter((pull) => pull.state === 'open' && pull.head?.sha?.toLowerCase() === sha);
  if (open.length !== 1) throw new Error(`expected_one_open_pr_for_head:${open.length}`);
  return { number: open[0].number, reviewedSha: expectedHeadSha };
}

/** `refs/heads/main` and `main` are the same ref; compare them as one. */
function normaliseRef(ref) {
  return String(ref ?? '').replace(/^refs\/heads\//, '').trim().toLowerCase();
}

/**
 * #1430 P1 `3985755149` — ONE QUERY FOR EVERY READER OF REVIEW EVIDENCE.
 *
 * The pre-merge gate had its own copy of this query. When the clean-result surface became load-bearing
 * I added `comments` here and not there, so the gate could never see Codex's zero-finding result and
 * refused every legitimately clean PR at merge. Two copies of an evidence query can disagree about what
 * the evidence is; one exported copy cannot.
 */
export const PULL_REQUEST_REVIEW_QUERY = `query($owner:String!,$name:String!,$number:Int!,$commentsBefore:String){repository(owner:$owner,name:$name){pullRequest(number:$number){number state mergeCommit{oid} headRefOid headRefName headRepository{nameWithOwner} baseRefName baseRefOid baseRepository{nameWithOwner} timelineItems(last:20,itemTypes:[READY_FOR_REVIEW_EVENT]){nodes{... on ReadyForReviewEvent{createdAt}}} files(first:100){nodes{path changeType} pageInfo{hasNextPage endCursor}} reviews(last:100){nodes{author{login} state commit{oid} body submittedAt} pageInfo{hasPreviousPage}} reviewThreads(first:100){nodes{isResolved comments(last:100){nodes{databaseId author{login} authorAssociation body commit{oid} originalCommit{oid} pullRequestReview{state commit{oid}}} pageInfo{hasPreviousPage}}} pageInfo{hasNextPage}} comments(last:100,before:$commentsBefore){nodes{id author{login} authorAssociation body createdAt} pageInfo{hasPreviousPage startCursor}}}}}`;

/**
 * The conversation surface is load-bearing and long-lived PRs routinely exceed one GraphQL page.
 * Ten pages is a bounded 1,000-comment read. Reaching the cap leaves `hasPreviousPage` true so the
 * existing receipt logic fails closed as `issue_comments_incomplete`.
 */
export const ISSUE_COMMENT_PAGE_CAP = 10;

/**
 * #1671 — THE CHANGED-FILE SURFACE IS PAGINATED TOO. It decides the review scope (`changedFiles`), and a combined release
 * candidate routinely exceeds one page of 100 paths, so `files(first:100)` alone made every such PR permanently
 * `changed_files_incomplete`. Ten pages is a bounded 1,000-path read. Anything this read cannot prove complete — the cap,
 * a failed or malformed page, a missing or repeating cursor, a duplicate or empty path, or the pull request's head, base
 * or repositories changing between pages — leaves `hasNextPage` true, so the receipt still fails closed.
 */
export const CHANGED_FILE_PAGE_CAP = 10;

export const PULL_REQUEST_FILES_PAGE_QUERY = `query($owner:String!,$name:String!,$number:Int!,$filesAfter:String!){repository(owner:$owner,name:$name){pullRequest(number:$number){headRefOid baseRefOid headRepository{nameWithOwner} baseRepository{nameWithOwner} files(first:100,after:$filesAfter){nodes{path changeType} pageInfo{hasNextPage endCursor}}}}}`;

const pageIdentity = (pr) => JSON.stringify([pr?.headRefOid ?? null, pr?.baseRefOid ?? null,
  pr?.headRepository?.nameWithOwner ?? null, pr?.baseRepository?.nameWithOwner ?? null]);

async function readAllChangedFiles({ pullRequest, request, pageCap }) {
  const incomplete = (nodes) => ({ nodes, pageInfo: { hasNextPage: true } });
  const first = pullRequest.files;
  if (!first || !Array.isArray(first.nodes)) return incomplete([]);
  const nodes = [];
  const seenPaths = new Set();
  const take = (pageNodes) => {
    for (const node of pageNodes) {
      const path = node?.path;
      if (typeof path !== 'string' || path === '' || seenPaths.has(path)) return false;
      seenPaths.add(path);
      nodes.push(typeof node.changeType === 'string' ? { path, changeType: node.changeType } : { path });
    }
    return true;
  };
  if (!take(first.nodes)) return incomplete(nodes);
  const identity = pageIdentity(pullRequest);
  const seenCursors = new Set();
  let pageInfo = first.pageInfo ?? { hasNextPage: true };
  let pagesRead = 1;
  while (pageInfo.hasNextPage === true) {
    const cursor = pageInfo.endCursor;
    if (pagesRead >= pageCap || typeof cursor !== 'string' || cursor === '' || seenCursors.has(cursor)) return incomplete(nodes);
    seenCursors.add(cursor);
    let payload;
    try { payload = await request(cursor); } catch { return incomplete(nodes); }
    const next = payload?.data?.repository?.pullRequest;
    if (payload?.errors?.length || !next || pageIdentity(next) !== identity) return incomplete(nodes);
    if (!next.files || !Array.isArray(next.files.nodes) || !take(next.files.nodes)) return incomplete(nodes);
    pageInfo = next.files.pageInfo ?? { hasNextPage: true };
    pagesRead += 1;
  }
  return pageInfo.hasNextPage === false ? { nodes, pageInfo: { hasNextPage: false } } : incomplete(nodes);
}

// GitHub GraphQL exposes the destination and rename kind, but not the source path. Cross-check the complete
// changed-file set against an immutable base...head comparison before admitting any previous name. The compare
// endpoint caps files: any truncation or mismatch holds rather than silently narrowing the review scope.
export async function collectRenamedPaths(files, base, head, compare) {
  if (files?.pageInfo?.hasNextPage !== false || !files.nodes.some(row => row.changeType === 'RENAMED')) return files;
  const incomplete = () => ({ ...files, pageInfo: { hasNextPage: true } });
  if (!/^[0-9a-f]{40}$/.test(base ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) return incomplete();
  let reply;
  try { reply = await compare(base, head); } catch { return incomplete(); }
  if (reply?.base_commit?.sha !== base || !Array.isArray(reply?.commits) || reply.commits.at(-1)?.sha !== head
      || !Array.isArray(reply?.files) || reply.files.length !== files.nodes.length) return incomplete();
  const byPath = new Map(reply.files.map(row => [row?.filename, row]));
  if (byPath.size !== files.nodes.length) return incomplete();
  const nodes = [];
  for (const node of files.nodes) {
    const row = byPath.get(node.path);
    const renamed = node.changeType === 'RENAMED';
    if (!row || (row.status === 'renamed') !== renamed) return incomplete();
    if (renamed && (typeof row.previous_filename !== 'string' || !row.previous_filename || row.previous_filename === node.path))
      return incomplete();
    nodes.push(renamed ? { ...node, previousPath: row.previous_filename } : node);
  }
  return { ...files, nodes };
}

// Preserve the actual PR file list for consumers requiring exact destination membership.
export function reviewScopePaths(files) {
  return [...new Set((files?.nodes ?? []).flatMap(({ path, changeType, previousPath }) =>
    files.pageInfo?.hasNextPage === false && changeType === 'RENAMED' && typeof previousPath === 'string' && previousPath
      ? [path, previousPath] : [path]))];
}

function commentIdentity(comment) {
  return String(comment?.id ?? `${comment?.createdAt ?? ''}\u0000${comment?.author?.login ?? ''}\u0000${comment?.body ?? ''}`);
}

// Immutable Git metadata only: no document bodies, candidate manifests or executable evidence.
const DOCUMENTATION_POSTIMAGE_IDENTITY_QUERY = `query documentationPostimageIdentity($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){number headRefOid baseRefOid baseRefName headRepository{nameWithOwner} baseRepository{nameWithOwner}}}}`;

async function readDocumentationPostimages({ repository, number, pullRequest, token }) {
  const admission = documentationEvidenceAdmission(repository, number);
  const head = pullRequest.headRefOid, base = pullRequest.baseRefOid;
  if (!admission || repository !== admission.repository || number !== admission.number || pullRequest.number !== number
      || pullRequest.baseRepository?.nameWithOwner !== repository || pullRequest.headRepository?.nameWithOwner !== repository
      || pullRequest.baseRefName !== 'main' || !/^[0-9a-f]{40}$/.test(head ?? '') || !/^[0-9a-f]{40}$/.test(base ?? '')
      || pullRequest.files?.pageInfo?.hasNextPage !== false || !Array.isArray(pullRequest.files.nodes)) return null;
  const changedFiles = new Map(pullRequest.files.nodes.map(row => [row.path, row.changeType]));
  const removed = admission.removed ?? [];
  // Modification-only applies to pinned postimages; separately pinned base paths must be actual deletions.
  if (admission.modifiedOnly && (admission.files.some(({ path }) => changedFiles.get(path) !== 'MODIFIED')
      || removed.some(({ path }) => changedFiles.get(path) !== 'DELETED'))) return null;
  // A removal profile is compared against the full review scope, including each renamed-away old path.
  const paths = removed.length ? reviewScopePaths(pullRequest.files) : pullRequest.files.nodes.map(row => row.path);
  const expected = new Set([...admission.files, ...removed].map(row => row.path));
  if (paths.length !== expected.size || new Set(paths).size !== paths.length || !paths.every(path => expected.has(path))) return null;
  const commit = await githubRequest(`/repos/${repository}/git/commits/${head}`, token);
  if (commit?.sha !== head || !/^[0-9a-f]{40}$/.test(commit?.tree?.sha ?? '')) return null;
  const tree = await githubRequest(`/repos/${repository}/git/trees/${commit.tree.sha}?recursive=1`, token);
  if (tree?.sha !== commit.tree.sha || tree.truncated !== false || !Array.isArray(tree.tree)) return null;
  const seen = new Set();
  const entries = [];
  for (const row of tree.tree) {
    if (typeof row?.path !== 'string' || row.path === '' || seen.has(row.path)) return null;
    seen.add(row.path);
    if (expected.has(row.path)) entries.push({ path: row.path, oid: row.sha, mode: row.mode, size: row.size, type: row.type,
      ...(admission.modifiedOnly ? { changeType: changedFiles.get(row.path) } : {}) });
  }
  let removedEntries;
  if (removed.length) {
    const removedPaths = new Set(removed.map(row => row.path));
    if ([...removedPaths].some(path => seen.has(path))) return null;
    const baseCommit = await githubRequest(`/repos/${repository}/git/commits/${base}`, token);
    if (baseCommit?.sha !== base || !/^[0-9a-f]{40}$/.test(baseCommit?.tree?.sha ?? '')) return null;
    const baseTree = await githubRequest(`/repos/${repository}/git/trees/${baseCommit.tree.sha}?recursive=1`, token);
    if (baseTree?.sha !== baseCommit.tree.sha || baseTree.truncated !== false || !Array.isArray(baseTree.tree)) return null;
    const baseSeen = new Set();
    removedEntries = [];
    for (const row of baseTree.tree) {
      if (typeof row?.path !== 'string' || row.path === '' || baseSeen.has(row.path)) return null;
      baseSeen.add(row.path);
      if (removedPaths.has(row.path)) removedEntries.push({ path: row.path, oid: row.sha, mode: row.mode, size: row.size,
        type: row.type, absentAtHead: !seen.has(row.path) });
    }
  }
  const [owner, name] = repository.split('/');
  const final = await githubRequest('/graphql', token, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: DOCUMENTATION_POSTIMAGE_IDENTITY_QUERY, variables: { owner, name, number } }) });
  const finalPr = final?.data?.repository?.pullRequest;
  if (final?.errors?.length || !finalPr || pageIdentity(finalPr) !== pageIdentity(pullRequest)
      || finalPr.number !== number || finalPr.baseRefName !== 'main') return null;
  return { repository, number, headRepository: repository, baseRef: 'main', headSha: head, baseSha: base,
    treeSha: tree.sha, complete: true, entries, ...(removedEntries ? { removedEntries } : {}) };
}

// Trust GitHub's immutable head tree, the writer and CI run attempts, and the writer's exact bytes.
export async function verifyCandidateRecordPostimages({ repository, number, pullRequest, request, download }) {
  const head = pullRequest.headRefOid, base = pullRequest.baseRefOid;
  const files = pullRequest.files;
  if (repository !== 'relativityE/speaksharp' || pullRequest.number !== number
      || pullRequest.baseRepository?.nameWithOwner !== repository || pullRequest.headRepository?.nameWithOwner !== repository
      || pullRequest.baseRefName !== 'main' || !/^[0-9a-f]{40}$/.test(head ?? '') || !/^[0-9a-f]{40}$/.test(base ?? '')
      || files?.pageInfo?.hasNextPage !== false || !Array.isArray(files.nodes)) return null;
  const paths = candidateRecordPaths(reviewScopePaths(files));
  if (!paths.length || paths.some(path => files.nodes.find(row => row.path === path)?.changeType !== 'ADDED')) return null;
  const endpoint = `/repos/${repository}`;
  const commit = await request(`${endpoint}/git/commits/${head}`);
  if (commit?.sha !== head || !/^[0-9a-f]{40}$/.test(commit?.tree?.sha ?? '')) return null;
  const tree = await request(`${endpoint}/git/trees/${commit.tree.sha}?recursive=1`);
  if (tree?.sha !== commit.tree.sha || tree.truncated !== false || !Array.isArray(tree.tree)) return null;
  const attempt = ({runId, attempt}) => request(`${endpoint}/actions/runs/${runId}/attempts/${attempt}`);
  for (const path of paths) {
    const rows = tree.tree.filter(row => row.path === path);
    const entry = rows[0];
    if (rows.length !== 1 || entry.type !== 'blob' || entry.mode !== '100644'
        || !/^[0-9a-f]{40}$/.test(entry.sha ?? '') || !Number.isSafeInteger(entry.size)
        || entry.size < 1 || entry.size > 16_384) return null;
    const blob = await request(`${endpoint}/git/blobs/${entry.sha}`);
    if (blob?.sha !== entry.sha || blob.size !== entry.size || blob.encoding !== 'base64' || typeof blob.content !== 'string') return null;
    const bytes = Buffer.from(blob.content, 'base64');
    if (bytes.length !== entry.size || createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== entry.sha) return null;
    const text = bytes.toString('utf8');
    const validated = validateReleaseRecordFile(text);
    if (!validated.ok || validated.version !== 'v2' || path !== `product_release/release-records/${validated.fileName}`) return null;
    const {record} = JSON.parse(text);
    if (record.state !== 'CANDIDATE' || record.operation !== 'frontend') return null;
    const [writer, ci] = await Promise.all([attempt(record.recordRun), attempt(record.ci)]);
    if (writer?.conclusion !== 'success' || ci?.status !== 'completed' || provenanceProblems(record, writer, ci).length) return null;
    const artifact = await download(record.recordRun.runId, record.recordRun.attempt);
    if (typeof artifact !== 'string' || !bytes.equals(Buffer.from(artifact))) return null;
  }
  return { repository, number, headSha: head, baseSha: base, paths };
}

export async function readPullRequest({ repository, number, token, pageCap = ISSUE_COMMENT_PAGE_CAP, filesPageCap = CHANGED_FILE_PAGE_CAP, currentRun, currentPush }) {
  const [owner, name] = repository.split('/');
  const query = PULL_REQUEST_REVIEW_QUERY;
  const requestPage = (commentsBefore = null) => githubRequest('/graphql', token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: { owner, name, number, commentsBefore } }),
  });
  const payload = await requestPage();
  if (payload.errors?.length || !payload.data?.repository?.pullRequest) throw new Error('github_graphql_pull_request_unavailable');
  const pullRequest = payload.data.repository.pullRequest;
  const comments = pullRequest.comments ?? { nodes: [], pageInfo: { hasPreviousPage: false } };
  const allComments = [...(comments.nodes ?? [])];
  let pageInfo = comments.pageInfo ?? { hasPreviousPage: false };
  let pagesRead = 1;

  while (pageInfo.hasPreviousPage === true && pagesRead < pageCap) {
    const cursor = pageInfo.startCursor;
    if (!cursor) break;
    let olderPayload;
    try {
      olderPayload = await requestPage(cursor);
    } catch {
      break;
    }
    const older = olderPayload?.data?.repository?.pullRequest?.comments;
    if (olderPayload?.errors?.length || !older) break;
    allComments.unshift(...(older.nodes ?? []));
    pageInfo = older.pageInfo ?? { hasPreviousPage: true };
    pagesRead += 1;
  }

  const seen = new Set();
  pullRequest.comments = {
    nodes: allComments
      .filter((comment) => {
        const identity = commentIdentity(comment);
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
      })
      .sort((a, b) => String(a?.createdAt ?? '').localeCompare(String(b?.createdAt ?? ''))
        || commentIdentity(a).localeCompare(commentIdentity(b))),
    pageInfo,
  };
  pullRequest.files = await readAllChangedFiles({
    pullRequest,
    pageCap: filesPageCap,
    request: (filesAfter) => githubRequest('/graphql', token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: PULL_REQUEST_FILES_PAGE_QUERY, variables: { owner, name, number, filesAfter } }),
    }),
  });
  pullRequest.files = await collectRenamedPaths(pullRequest.files, pullRequest.baseRefOid, pullRequest.headRefOid,
    (base, head) => githubRequest(`/repos/${repository}/compare/${base}...${head}`, token, { signal: AbortSignal.timeout(10_000) }));
  const namedOpen = repository === 'relativityE/speaksharp' && number === 2141 && pullRequest.state === 'OPEN';
  const namedMerged = repository === 'relativityE/speaksharp' && number === 2141 && pullRequest.state === 'MERGED';
  pullRequest.candidateRecordEvidence = null;
  if (candidateRecordPaths(reviewScopePaths(pullRequest.files)).length) {
    try {
      pullRequest.candidateRecordEvidence = await verifyCandidateRecordPostimages({
        repository, number, pullRequest,
        request: path => githubRequest(path, token, { signal: AbortSignal.timeout(10_000) }),
        download: (id, attempt) => downloadRecord(id, attempt, token),
      });
    } catch { /* Missing, expired or unreadable evidence never qualifies. */ }
  }
  // #1438 PM RETURN `5639978861` — the branch moves the Ready-trigger binding is checked against.
  pullRequest.headRefHistory = await readHeadRefHistory({ pullRequest, token });
  pullRequest.reviewCarryForward = null;
  const original = !namedOpen && !namedMerged && missingReviewOnly(buildExactReviewReceipt({
    pullRequest, expectedHeadSha: pullRequest.headRefOid,
  })) ? historicalReview(pullRequest) : null;
  if (original) {
    try {
      pullRequest.reviewCarryForward = await collectCarryForward(pullRequest, original,
        path => githubRequest(path, token, { signal: AbortSignal.timeout(10000) }));
    } catch { /* Missing Git evidence never carries a review forward. */ }
  }
  if (documentationEvidenceAdmission(repository, number) !== null) {
    // All consumers (including the live merge guard) use this exported reader.
    // Never retain an API-supplied/candidate field as evidence if acquisition fails.
    pullRequest.documentationEvidence = null;
    try {
      if (namedOpen) {
        const admission = documentationEvidenceAdmission(repository, number);
        const read = path => githubRequest(path, token, { signal: AbortSignal.timeout(10_000) });
        if (pullRequest.number !== number || pullRequest.baseRefName !== 'main'
            || pullRequest.baseRepository?.nameWithOwner !== repository
            || pullRequest.headRepository?.nameWithOwner !== repository) return pullRequest;
        const args = { repository, number, head: pullRequest.headRefOid, read };
        const checkout = await readNamedDocumentationCiCheckout({ ...args, currentRun,
          download: artifact => downloadPriorCiOrigin({ ...artifact, token }) });
        const scope = checkout && await proveNamedDocumentationMergeScope({ ...args, merge: checkout.merge, files: admission.files });
        if (scope && scope.treeSha === checkout.tree) {
          pullRequest.documentationEvidence = { ...scope, runId: checkout.runId, attempt: checkout.attempt };
          pullRequest.baseRefOid = scope.baseSha;
          pullRequest.files = { nodes: scope.entries.map(({ path, changeType }) => ({ path, changeType })),
            pageInfo: { hasNextPage: false, endCursor: null } };
        }
      } else if (namedMerged) {
        const admission = documentationEvidenceAdmission(repository, number);
        if (currentPush && hasLiveReviewSurfaces(pullRequest)
            && pullRequest.number === number && pullRequest.mergeCommit?.oid === currentPush.sha
            && pullRequest.baseRefName === 'main' && pullRequest.baseRepository?.nameWithOwner === repository
            && pullRequest.headRepository?.nameWithOwner === repository) {
          const scope = await proveNamedDocumentationMergedPush({
            repository, number, head: pullRequest.headRefOid, files: admission.files, currentPush,
            read: path => githubRequest(path, token, { signal: AbortSignal.timeout(10_000) }),
            download: artifact => downloadPriorCiOrigin({ ...artifact, token }),
            downloadReview: artifact => downloadPriorCiReviewQualification({ ...artifact, token }),
          });
          if (scope) {
            pullRequest.documentationEvidence = scope;
            pullRequest.baseRefOid = scope.baseSha;
            pullRequest.files = { nodes: scope.entries.map(({ path, changeType }) => ({ path, changeType })),
              pageInfo: { hasNextPage: false, endCursor: null } };
          }
        }
      } else {
        pullRequest.documentationEvidence = await readDocumentationPostimages({ repository, number, pullRequest, token });
      }
    }
    catch { /* Unreadable metadata keeps the named carrier unqualified. */ }
  }
  return pullRequest;
}

/** Activity-log entries read for one branch. A full page may hide more, so it reports the history incomplete. */
export const HEAD_REF_HISTORY_PAGE_SIZE = 100;

/**
 * The PR branch's moves — full SHAs and times — from GitHub's repository activity log, which keeps them after the
 * branch is deleted on merge (the push lane reads exactly that case). A deletion is not a move. Unreadable is
 * `null`, and a full page is `complete: false`; the Ready-trigger binding holds on either.
 */
async function readHeadRefHistory({ pullRequest, token }) {
  const repository = pullRequest?.headRepository?.nameWithOwner;
  const branch = pullRequest?.headRefName;
  if (!repository || !branch) return null;
  const activity = await optionalGithubRequest(
    `/repos/${repository}/activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=${HEAD_REF_HISTORY_PAGE_SIZE}`,
    token,
  );
  if (activity === UNREADABLE || !Array.isArray(activity)) return null;
  return {
    complete: activity.length < HEAD_REF_HISTORY_PAGE_SIZE,
    moves: activity
      .filter((entry) => entry?.activity_type !== 'branch_deletion')
      .map((entry) => ({ after: String(entry?.after ?? '').toLowerCase(), timestamp: entry?.timestamp ?? null })),
  };
}

/**
 * #1430 P1 — UNVERIFIED IS A DISTINCT REPORTED STATE, NOT A HOLD. THE REOPEN GAP IS CLOSED ELSEWHERE.
 *
 * This has now been decided twice and the second answer is the durable one, so both are recorded.
 *
 * The reopen problem is real: GitHub emits NO workflow event when a review thread is resolved or
 * unresolved, so no trigger list can refresh a green check after a reopen. I first closed that by
 * making `'unverified'` enforcement HOLD, reasoning that the repository's live enforcement was the only
 * remaining protection and an unverifiable protection must not read as qualified.
 *
 * That was wrong in practice, and the reason is decisive: `github.token` cannot read the admin surfaces
 * that reveal branch protection, and a PR-controlled workflow must never be handed `GH_PAT`. So
 * `'unverified'` is the PERMANENT state of every candidate, and holding on it deadlocks the entire
 * queue for a credential gap no candidate can fix. A gate that no candidate can ever pass is not a
 * gate; it is an outage.
 *
 * So enforcement returns to three distinct reported outcomes — enforced, not enforced, unverifiable —
 * and the reopen gap is closed by FRESHNESS instead: a qualification receipt must be produced
 * immediately before merge, and a stale receipt disqualifies. A thread reopened after a receipt was
 * written makes that receipt stale by construction, which needs no webhook and no elevated token.
 *
 * A definite `false` still disqualifies: that is a real, readable finding about the base branch, and it
 * is something a repository owner can actually fix.
 *
 * Extracted and exported deliberately: while this decision lived inline in `main()` no casualty could
 * reach it, and a mutation collapsing `unverified` back into `not_enforced` survived the suite.
 */
export function applyEnforcementToReceipt(receipt, enforcement) {
  if (enforcement === false) {
    receipt.qualified = false;
    receipt.reasons.push('review_thread_resolution_not_enforced_at_merge');
  } else if (enforcement === 'unverified') {
    // Reported, never blocking: this describes THIS RUN's credentials, not the repository, and no
    // candidate can fix it. The reopen gap it used to guard is closed by receipt freshness instead.
    receipt.warnings = [...(receipt.warnings ?? []), 'review_thread_resolution_enforcement_unverified'];
  }
  receipt.reviewThreadResolutionEnforced = enforcement;
  return receipt;
}

/** A missing review/thread surface is not a clean API snapshot. */
export function hasLiveReviewSurfaces(pullRequest) {
  return [['files','hasNextPage'], ['reviews','hasPreviousPage'], ['reviewThreads','hasNextPage'],
    ['comments','hasPreviousPage']].every(([field, page]) =>
    Array.isArray(pullRequest?.[field]?.nodes) && typeof pullRequest[field].pageInfo?.[page] === 'boolean')
    && pullRequest.reviewThreads.nodes.every(thread => typeof thread?.isResolved === 'boolean'
      && Array.isArray(thread.comments?.nodes) && typeof thread.comments.pageInfo?.hasPreviousPage === 'boolean');
}

/** The same read-only collector used by CI, also available to the local merge guard. */
export async function collectLiveReviewReceipt({ repository, number, token, expectedHeadSha, expectedBaseSha,
  readPull = readPullRequest, currentRun, currentPush, readEnforcement = readReviewThreadResolutionEnforcement } = {}) {
  const pullRequest = await readPull({ repository, number, token, ...(currentRun ? { currentRun } : {}),
    ...(currentPush && expectedBaseSha === undefined ? { currentPush } : {}) });
  // CI's post-merge target is intentionally different. The guard names the
  // exact base and this path must be a still-open PR from that API snapshot.
  if (expectedBaseSha !== undefined && (!hasLiveReviewSurfaces(pullRequest) || pullRequest?.state !== 'OPEN' || pullRequest.number !== number
    || pullRequest.baseRefName !== 'main' || pullRequest.baseRepository?.nameWithOwner !== repository
    || pullRequest.headRefOid?.toLowerCase() !== expectedHeadSha?.toLowerCase()
    || pullRequest.baseRefOid?.toLowerCase() !== expectedBaseSha?.toLowerCase())) {
    throw new Error('Requested live PR identity unavailable');
  }
  const receipt = buildReviewReceipt({ pullRequest, expectedHeadSha });
  const enforcement = await readEnforcement({ repository, branch: pullRequest.baseRefName, token });
  return applyEnforcementToReceipt(receipt, enforcement);
}

async function main() {
  const repository = process.env.GITHUB_REPOSITORY ?? '';
  const expectedHeadSha = process.env.EXPECTED_HEAD_SHA ?? '';
  const token = process.env.GITHUB_TOKEN ?? '';
  if (!/^[^/]+\/[^/]+$/.test(repository) || !/^[0-9a-f]{40}$/i.test(expectedHeadSha) || !token) {
    console.error('NOT REVIEW-QUALIFIED: github_repository, expected_head_sha, or github_token missing');
    process.exit(1);
  }

  try {
    const { number, reviewedSha } = await resolveQualificationTarget({
      repository,
      expectedHeadSha,
      token,
      explicitNumber: process.env.PR_NUMBER,
      eventName: process.env.GITHUB_EVENT_NAME ?? '',
      baseRef: process.env.GITHUB_BASE_REF_FOR_PUSH ?? '',
    });
    // On a push this is the reviewed head, not the pushed merge commit — see resolveQualificationTarget.
    const currentRun = number === 2141 && repository === 'relativityE/speaksharp'
      && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'pull_request'
      ? { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
        merge: process.env.GITHUB_REF === 'refs/pull/2141/merge' ? process.env.GITHUB_SHA : null }
      : undefined;
    const currentPush = number === 2141 && repository === 'relativityE/speaksharp'
      && process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_EVENT_NAME === 'push'
      && process.env.GITHUB_REF === 'refs/heads/main' && process.env.GITHUB_SHA === expectedHeadSha
      ? { id: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT), sha: process.env.GITHUB_SHA }
      : undefined;
    const receipt = await collectLiveReviewReceipt({ repository, number, token, expectedHeadSha: reviewedSha, currentRun, currentPush });
    if (process.env.REVIEW_QUALIFICATION_FILE) {
      writeFileSync(process.env.REVIEW_QUALIFICATION_FILE, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
    }
    console.log(formatReviewQualification(receipt));
    if (!receipt.qualified) process.exit(1);
  } catch (error) {
    console.error(`NOT REVIEW-QUALIFIED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
