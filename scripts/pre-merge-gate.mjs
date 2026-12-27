/**
 * #1430 P1 — THE PRE-MERGE BOUNDARY, WHICH DID NOT EXIST.
 *
 * Codex at `2e73a65d81`: freshness was checked only where a receipt is CREATED, never where a merge is
 * DECIDED. `merge-qualification` consumes job conclusions and nothing else — it never reloads the
 * receipt or re-reads thread state — so the whole chain still rested on a check that cannot re-fire.
 *
 * The gap is specific and it is not closable by triggers. GitHub emits no workflow event when a review
 * thread is resolved or unresolved, so a thread reopened after a green run leaves the required check
 * green until something unrelated happens to re-run it. Adding a trigger is not an option because the
 * event does not exist, and reading branch protection to prove the repository would block it is not an
 * option either: `github.token` cannot see the admin surfaces and a PR-controlled workflow must never
 * be handed `GH_PAT`.
 *
 * What IS available is the moment of merge itself. This module is that moment. It re-reads live thread
 * state, revalidates the age of a fresh API (or explicitly supplied) review receipt, and refuses to invoke the merge
 * unless both hold. A thread reopened at any point before merge is seen, because the read happens after
 * the reopen by construction.
 *
 * TWO INDEPENDENT CONDITIONS, DELIBERATELY. A live read alone would accept an ancient receipt whose
 * other evidence — CI, evidence artifacts — no longer describes the tree. An age check alone would
 * accept a fresh receipt while a thread sat reopened. Neither subsumes the other, so both are required
 * and each has its own casualty.
 *
 * THE MERGE EXECUTOR IS INJECTED AND CALLED LAST. It is the only side effect here, so "did we refuse?"
 * is observable as "was it called?" — which is what makes the refusals testable rather than asserted.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildReviewReceipt, collectLiveReviewReceipt, hasLiveReviewSurfaces, readPullRequest as readPullRequestLive } from './collect-review-qualification.mjs';
import { carryForwardBound } from './review-carry-forward.mjs';
import { specializedGitHubReader, verifySpecializedQualification } from './ci-merge-qualification.mjs';

export const PRE_MERGE_RECEIPT_MAX_AGE_MS = 60 * 60 * 1000;

/** Why a merge was refused. Bounded, so a caller cannot invent a reason that reads as permission. */
export const PRE_MERGE_HOLD = Object.freeze({
  RECEIPT_MISSING: 'pre_merge_receipt_missing',
  RECEIPT_API_UNAVAILABLE: 'pre_merge_api_receipt_unavailable',
  RECEIPT_UNDATED: 'pre_merge_receipt_generated_at_missing_or_invalid',
  RECEIPT_STALE: 'pre_merge_receipt_stale',
  RECEIPT_FUTURE: 'pre_merge_receipt_generated_in_the_future',
  LIVE_READ_FAILED: 'pre_merge_live_thread_read_failed',
  HEAD_MOVED: 'pre_merge_head_moved',
  LIVE_FINDINGS: 'pre_merge_live_release_findings',
  /*
   * Codex P1s at `bef689f007`, and both were mine. The boundary validated the stored receipt's AGE and
   * nothing else, and judged the live read by `findingCount` alone.
   *
   * A fresh receipt from ANOTHER pull request, another head, or a run that was never eligible therefore
   * passed — the age was all that was ever checked. And `findingCount` counts only what the first page
   * returned, so a pull request with more than 100 threads/reviews/files/comments could hide a reopened
   * P0/P1 on page two and still merge. `buildReviewReceipt()` already reports both conditions in
   * `qualified`/`reasons`, including the `*_incomplete` pagination reasons; the boundary looked past that
   * verdict and re-derived a weaker one.
   *
   * Both receipts are now BOUND: qualified, no reasons, and addressed to this pull request and this head.
   */
  RECEIPT_NOT_QUALIFIED: 'pre_merge_receipt_not_qualified',
  RECEIPT_WRONG_PR: 'pre_merge_receipt_addresses_another_pull_request',
  RECEIPT_WRONG_HEAD: 'pre_merge_receipt_addresses_another_head',
  LIVE_NOT_QUALIFIED: 'pre_merge_live_receipt_not_qualified',
  /*
   * #1430 P1s `3986417417` + `3986417422`. The guard bound the HEAD and nothing else about where the merge
   * lands: `gh pr merge <n>` resolved `<n>` in whatever repository the checkout belongs to, and a reviewed
   * head could squash onto a `main` that advanced after authorization. A merge is now authorized for one
   * repository, one pull request, one head and one base, and each of them is checked.
   */
  REPOSITORY_UNAUTHORIZED: 'pre_merge_repository_missing_or_malformed',
  BASE_UNAUTHORIZED: 'pre_merge_base_sha_missing_or_malformed',
  RECEIPT_WRONG_REPOSITORY: 'pre_merge_receipt_addresses_another_repository',
  RECEIPT_WRONG_BASE: 'pre_merge_receipt_addresses_another_base',
  LIVE_WRONG_REPOSITORY: 'pre_merge_live_pull_request_in_another_repository',
  BASE_MOVED: 'pre_merge_base_moved',
  BASE_NOT_MAIN: 'pre_merge_base_branch_is_not_main',
  /*
   * #1430 P1 `3988517243`. The base can advance between the guard's final live read and the merge, and no
   * merge API can pin it. GitHub's "Require branches to be up to date before merging", bound to admins, is what
   * rejects an out-of-date head at merge time — so the guard requires that enforcement, and reports GitHub's
   * rejection by name when the race is lost.
   */
  UP_TO_DATE_NOT_ENFORCED: 'pre_merge_base_up_to_date_not_enforced',
  UP_TO_DATE_UNREADABLE: 'pre_merge_base_up_to_date_enforcement_unreadable',
  MERGE_REJECTED: 'pre_merge_merge_rejected_by_github',
  SPECIALIZED_NOT_QUALIFIED: 'pre_merge_specialized_not_qualified',
});

/**
 * Is this receipt qualified, addressed to this merge, and free of reasons?
 *
 * Shared by the stored and the live receipt on purpose: the two failure modes Codex found were the same
 * omission applied to each, so one predicate closes both and neither can drift from the other.
 */
function bindingHolds({ receipt, repository, prNumber, expectedHeadSha, expectedBaseSha, codes }) {
  const holds = [];
  const head = String(expectedHeadSha ?? '').toLowerCase();
  /*
   * EVERY FIELD IS REQUIRED TO BE PRESENT AND CORRECTLY TYPED. ABSENCE IS NOT A ZERO.
   *
   * Codex P1 at `e2d72b66cf`, reproduced by invoking the executor with a fresh, matching,
   * `qualified: true` receipt that simply OMITTED `reasons` and `findingCount`. My predicates were
   * `Array.isArray(reasons) && length > 0` and `(findingCount ?? 0) > 0`, so every one of these passed:
   * both fields missing; `reasons: 'open_findings:1'` as a string, where `Array.isArray` is false;
   * `findingCount: '0'` as a string, where `> 0` is false; and a negative count.
   *
   * This is the same error as #1430's own original finding — a missing `skippedTestFiles` array read as
   * "nothing was skipped" — which I required presence for in the merge script and then defaulted to
   * permissive in the boundary guarding it. So the contract here is explicit: `reasons` must BE an empty
   * array and `findingCount` must BE the integer zero. A receipt that cannot state these plainly is
   * malformed, and malformed evidence fails closed.
   */
  if (receipt?.qualified !== true) holds.push(codes.notQualified);
  if (!Array.isArray(receipt?.reasons) || receipt.reasons.length !== 0) holds.push(codes.notQualified);
  if (!Number.isInteger(receipt?.findingCount) || receipt.findingCount !== 0) {
    holds.push(codes.notQualified);
  }
  // A receipt that names no pull request cannot be shown to address THIS one.
  if (prNumber !== undefined && Number(receipt?.pullRequestNumber) !== Number(prNumber)) {
    holds.push(codes.wrongPr);
  }
  const currentSha = String(receipt?.currentSha ?? '').toLowerCase();
  const reviewedSha = String(receipt?.reviewedSha ?? '').toLowerCase();
  if (currentSha !== head || (reviewedSha !== head && (!carryForwardBound(receipt)
      || receipt.reviewCarryForward.integrationBaseSha !== expectedBaseSha))) holds.push(codes.wrongHead);
  // The same rule for WHERE the evidence applies: an absent repository or base is not a match.
  if (!receipt?.repository || String(receipt.repository) !== String(repository ?? '')) {
    holds.push(codes.wrongRepository);
  }
  if (!receipt?.baseSha || String(receipt.baseSha).toLowerCase() !== String(expectedBaseSha ?? '').toLowerCase()) {
    holds.push(codes.wrongBase);
  }
  return [...new Set(holds)];
}

/**
 * Decide whether a merge may be invoked, and invoke it only if so.
 *
 * `readPullRequest` and `mergeExecutor` are injected rather than imported so this boundary can be
 * driven end to end by a casualty. The real callers pass the live GraphQL reader and the real merge.
 */
export async function guardedMerge({
  repository,
  prNumber,
  expectedHeadSha,
  expectedBaseSha,
  token,
  priorReceipt,
  collectDefaultReceipt,
  readPullRequest,
  readBaseProtection,
  readSpecializedQualification,
  mergeExecutor,
  now,
  maxAgeMs = PRE_MERGE_RECEIPT_MAX_AGE_MS,
} = {}) {
  const holds = [];

  /*
   * THE AUTHORIZATION ITSELF MUST BE WELL-FORMED before anything is compared against it. An empty or
   * malformed value would otherwise "match" evidence that is equally empty or equally malformed.
   */
  if (!/^[^/\s]+\/[^/\s]+$/.test(String(repository ?? ''))) holds.push(PRE_MERGE_HOLD.REPOSITORY_UNAUTHORIZED);
  if (!/^[0-9a-f]{40}$/i.test(String(expectedBaseSha ?? ''))) holds.push(PRE_MERGE_HOLD.BASE_UNAUTHORIZED);

  // Only an omitted receipt enters the collector path. null (explicit but
  // unreadable) and invalid supplied evidence must never fall back to API.
  const apiReceipt = priorReceipt === undefined && typeof collectDefaultReceipt === 'function';
  if (apiReceipt && holds.length === 0) {
    try {
      priorReceipt = await collectDefaultReceipt({ repository, number: prNumber, token, expectedHeadSha, expectedBaseSha });
    } catch {
      holds.push(PRE_MERGE_HOLD.RECEIPT_API_UNAVAILABLE);
    }
  }
  const decisionTime = () => now ?? Date.now();
  const receiptAgeHolds = () => {
    const producedAt = Date.parse(String(priorReceipt?.generatedAt ?? ''));
    if (!Number.isFinite(producedAt)) return [PRE_MERGE_HOLD.RECEIPT_UNDATED];
    const age = decisionTime() - producedAt;
    if (age < 0) return [PRE_MERGE_HOLD.RECEIPT_FUTURE];
    if (age > maxAgeMs) return [`${PRE_MERGE_HOLD.RECEIPT_STALE}:${Math.round(age / 1000)}s`];
    return [];
  };

  /*
   * THE RECEIPT'S AGE IS CHECKED FIRST, and a missing one is a hold rather than a reason to skip the
   * check. "No receipt" and "a receipt we cannot date" are both indistinguishable from stale, and
   * treating either as permission is the failure this exists to prevent.
   */
  if (!priorReceipt || typeof priorReceipt !== 'object') {
    holds.push(PRE_MERGE_HOLD.RECEIPT_MISSING);
  } else {
    holds.push(...receiptAgeHolds());
    // Age alone was the whole of the old check. A fresh receipt from another PR or head passed it.
    holds.push(...bindingHolds({
      receipt: priorReceipt,
      repository,
      prNumber,
      expectedHeadSha,
      expectedBaseSha,
      codes: {
        notQualified: PRE_MERGE_HOLD.RECEIPT_NOT_QUALIFIED,
        wrongPr: PRE_MERGE_HOLD.RECEIPT_WRONG_PR,
        wrongHead: PRE_MERGE_HOLD.RECEIPT_WRONG_HEAD,
        wrongRepository: PRE_MERGE_HOLD.RECEIPT_WRONG_REPOSITORY,
        wrongBase: PRE_MERGE_HOLD.RECEIPT_WRONG_BASE,
      },
    }));
  }

  /*
   * THE LIVE RE-READ. This is the half that sees a reopened thread, and it must happen here rather than
   * be taken from the green run — a receipt from that run cannot know about a reopen that came after it.
   * A read that throws is a hold: an unreadable thread state is not an empty one.
   */
  let live = null;
  try {
    live = await readPullRequest({ repository, number: prNumber, token });
  } catch { /* handled below */ }

  if (!live || (apiReceipt && !hasLiveReviewSurfaces(live))) holds.push(PRE_MERGE_HOLD.LIVE_READ_FAILED);
  if (live) {
    const liveHead = live?.headRefOid?.toLowerCase?.() ?? '';
    const expected = String(expectedHeadSha ?? '').toLowerCase();
    // The authorization named a SHA. If the head moved, this decision is about a different tree.
    if (!liveHead || liveHead !== expected) holds.push(PRE_MERGE_HOLD.HEAD_MOVED);
    if (apiReceipt && live.state !== 'OPEN') holds.push(`${PRE_MERGE_HOLD.LIVE_NOT_QUALIFIED}:not_open`);

    /*
     * THE BASE AND THE REPOSITORY, LIVE. The authorization named one base SHA in one repository. If the
     * base advanced, the reviewed head would land on a tree nobody reviewed; if the pull request lives in
     * another repository, this is not the merge that was authorized. Missing is a hold, never a skip.
     * `gh pr merge` has no match-base flag, so this read is the base check.
     */
    // The authorization is for `main`. Another branch is not that merge, even if its tip equals the base SHA.
    if (live?.baseRefName !== 'main') holds.push(PRE_MERGE_HOLD.BASE_NOT_MAIN);
    const liveBase = live?.baseRefOid?.toLowerCase?.() ?? '';
    if (!liveBase || liveBase !== String(expectedBaseSha ?? '').toLowerCase()) holds.push(PRE_MERGE_HOLD.BASE_MOVED);
    const liveRepository = String(live?.baseRepository?.nameWithOwner ?? '');
    if (!liveRepository || liveRepository !== String(repository ?? '')) {
      holds.push(PRE_MERGE_HOLD.LIVE_WRONG_REPOSITORY);
    }

    const liveReceipt = buildReviewReceipt({ pullRequest: live, expectedHeadSha: expected });
    /*
     * THE LIVE RECEIPT'S OWN VERDICT GOVERNS, not a count taken from it.
     *
     * `buildReviewReceipt()` sets `qualified: false` with a `*_incomplete` reason when the read was
     * truncated — more than 100 threads, reviews, files or thread comments — and `findingCount` only
     * ever describes the page that came back. Judging by the count alone let a reopened P0/P1 on page
     * two read as zero findings and merge. The count is still reported, because it says WHY.
     */
    if ((liveReceipt.findingCount ?? 0) > 0) {
      holds.push(`${PRE_MERGE_HOLD.LIVE_FINDINGS}:${liveReceipt.findingCount}`);
    }
    if (liveReceipt.qualified !== true) {
      const why = (liveReceipt.reasons ?? []).join('|') || 'unqualified';
      holds.push(`${PRE_MERGE_HOLD.LIVE_NOT_QUALIFIED}:${why}`);
    }
    if (priorReceipt?.reviewEvidence === 'identical_patch' || liveReceipt.reviewEvidence === 'identical_patch') {
      if (priorReceipt?.reviewedSha !== liveReceipt.reviewedSha
        || priorReceipt?.reviewCarryForward?.hash !== liveReceipt.reviewCarryForward?.hash
        || priorReceipt?.reviewCarryForward?.reviewedBaseSha !== liveReceipt.reviewCarryForward?.reviewedBaseSha) {
        holds.push(`${PRE_MERGE_HOLD.LIVE_NOT_QUALIFIED}:carried_review_proof_mismatch`);
      }
    }
  }

  /*
   * THE BASE RACE IS CLOSED BY GITHUB, SO REQUIRE THAT GITHUB IS CLOSING IT.
   *
   * `gh pr merge` and every GraphQL merge input bind the HEAD only, so the base can still advance between the
   * live read above and the merge below. With "Require branches to be up to date before merging" enforced for
   * admins, GitHub itself rejects an out-of-date head at merge time — the atomic check this boundary cannot
   * perform. Only the exact `enforced` verdict passes. A read that fails (or a reader that was never supplied)
   * is unreadable, and unreadable is never enabled.
   */
  let upToDate;
  let upToDateUnreadable = false;
  try {
    upToDate = await readBaseProtection({ repository, token });
  } catch {
    upToDateUnreadable = true;
  }
  if (upToDateUnreadable) holds.push(PRE_MERGE_HOLD.UP_TO_DATE_UNREADABLE);
  else if (upToDate !== 'enforced') holds.push(PRE_MERGE_HOLD.UP_TO_DATE_NOT_ENFORCED);

  if (holds.length === 0) holds.push(...receiptAgeHolds());
  // The named carrier's actual main can differ from the cached PR base. A fresh independently
  // verified CI checkout and scope must still match after reading GitHub protection.
  if (holds.length === 0 && repository === 'relativityE/speaksharp' && prNumber === 2141) {
    try {
      const latest = await readPullRequest({ repository, number: prNumber, token });
      const initial = live?.documentationEvidence, proof = latest?.documentationEvidence;
      const receipt = buildReviewReceipt({ pullRequest: latest, expectedHeadSha });
      if (!initial || !proof || proof.complete !== true || proof.baseSha !== expectedBaseSha
          || proof.headSha !== expectedHeadSha || latest.state !== 'OPEN'
          || latest.baseRefName !== 'main' || latest.baseRepository?.nameWithOwner !== repository
          || latest.headRepository?.nameWithOwner !== repository
          || proof.mergeSha !== initial.mergeSha || proof.treeSha !== initial.treeSha
          || proof.runId !== initial.runId || proof.attempt !== initial.attempt || receipt.qualified !== true) {
        holds.push(PRE_MERGE_HOLD.LIVE_READ_FAILED);
      }
    } catch { holds.push(PRE_MERGE_HOLD.LIVE_READ_FAILED); }
  }
  // The real CLI always supplies this final read. Pure unit callers may omit it
  // when exercising unrelated receipt logic with an injected non-merging executor.
  // A newly pending or failed independent workflow must never reuse stale green CI.
  if (holds.length === 0 && readSpecializedQualification !== undefined) {
    try {
      const qualification = await readSpecializedQualification({ repository, prNumber, expectedHeadSha, expectedBaseSha, token });
      if (qualification?.qualified !== true) holds.push(PRE_MERGE_HOLD.SPECIALIZED_NOT_QUALIFIED);
    } catch { holds.push(PRE_MERGE_HOLD.SPECIALIZED_NOT_QUALIFIED); }
    holds.push(...receiptAgeHolds());
  }
  if (holds.length > 0) {
    // The executor is NEVER reached on a hold. That is the whole contract.
    return { merged: false, holds, mergeInvoked: false };
  }

  /*
   * The merge can still be refused — above all when the base advanced after the final live read and GitHub
   * rejects the now out-of-date head. That is a rejection to report by name: never an unhandled error, and
   * never a merge.
   */
  let result;
  try {
    result = await mergeExecutor({ repository, number: prNumber, expectedHeadSha, expectedBaseSha });
  } catch (error) {
    return {
      merged: false,
      holds: [PRE_MERGE_HOLD.MERGE_REJECTED],
      mergeInvoked: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  return { merged: true, holds: [], mergeInvoked: true, result };
}


/**
 * THE PROTECTION READER. Reads `main`'s classic branch protection with the operator's own token and returns
 * `'enforced'` only when GitHub will reject an out-of-date head for EVERY actor: required status checks in
 * strict ("up to date") mode AND `enforce_admins`. Strict mode that admins may bypass would not bind an admin
 * operator. Any non-OK response throws, and the caller holds on it as unreadable.
 */
async function readBaseProtectionLive({ repository, token }) {
  const res = await fetch(`https://api.github.com/repos/${repository}/branches/main/protection`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!res.ok) throw new Error(`github_protection_http_${res.status}`);
  const protection = await res.json();
  return protection?.required_status_checks?.strict === true && protection?.enforce_admins?.enabled === true
    ? 'enforced'
    : 'not_enforced';
}

/**
 * THE ONLY PLACE THIS REPOSITORY INVOKES A MERGE.
 *
 * `GUARDED_MERGE_GH_BIN` exists so a casualty can substitute a recorder for `gh` and then assert on
 * whether a merge was ATTEMPTED — the observation that cannot be satisfied by a gate which reports a
 * refusal and merges anyway. It defaults to the real binary, so production behaviour is unchanged.
 */
function ghMergeExecutor({ repository, number, expectedHeadSha }) {
  const bin = process.env.GUARDED_MERGE_GH_BIN || 'gh';
  // `--repo` is the repository the guard validated. Without it `gh` resolves the number against whatever
  // repository the current checkout belongs to (Codex P1 `3986417417`).
  const args = ['pr', 'merge', String(number), '--squash', '--delete-branch',
    '--match-head-commit', String(expectedHeadSha), '--repo', String(repository)];
  const run = spawnSync(bin, args, { stdio: 'inherit' });
  if (run.status !== 0) throw new Error(`gh_pr_merge_failed_status_${run.status}`);
  return { invoked: true, args };
}

/**
 * CLI. The release procedure invokes this file directly from a clean worktree pinned to the exact
 * authorized base SHA. It must never be reached through a package script in the candidate checkout.
 *
 * The guard is not advisory here — it is the only path to the merge, because the merge call lives
 * behind it in this same module and nothing else in the repository invokes one. A hold exits non-zero
 * having called nothing.
 */
export function readExplicitReceipt(receiptPath) {
  if (receiptPath === undefined) return undefined;
  if (!receiptPath || !existsSync(receiptPath)) return null;
  try { return JSON.parse(readFileSync(receiptPath, 'utf8')); } catch { return null; }
}

export async function main(argv = process.argv.slice(2)) {
  const arg = (n) => argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
  const repository = arg('repo') ?? process.env.GITHUB_REPOSITORY ?? '';
  const prNumber = arg('pr') ?? process.env.PR_NUMBER ?? '';
  const expectedHeadSha = arg('sha') ?? process.env.EXPECTED_HEAD_SHA ?? '';
  const expectedBaseSha = arg('base-sha') ?? process.env.EXPECTED_BASE_SHA ?? '';
  const receiptPath = arg('receipt') ?? process.env.REVIEW_QUALIFICATION_FILE;
  const token = process.env.GITHUB_TOKEN ?? '';

  if (!/^[^/]+\/[^/]+$/.test(repository) || !/^[1-9]\d*$/.test(prNumber)
      || !/^[0-9a-f]{40}$/i.test(expectedHeadSha) || !/^[0-9a-f]{40}$/i.test(expectedBaseSha) || !token) {
    console.error('MERGE HELD: usage --repo=<owner/name> --pr=<n> --sha=<40-hex head> --base-sha=<40-hex base> '
      + '[--receipt=<file>], with GITHUB_TOKEN set (default receipt: live GitHub API)');
    return 2;
  }

  // Undefined means not supplied; null means an explicitly selected artifact
  // was unusable. Never silently switch the operator's explicit evidence.
  const priorReceipt = readExplicitReceipt(receiptPath);

  const outcome = await guardedMerge({
    repository,
    prNumber: Number(prNumber),
    expectedHeadSha,
    expectedBaseSha,
    token,
    priorReceipt,
    collectDefaultReceipt: collectLiveReviewReceipt,
    readPullRequest: readPullRequestLive,
    readBaseProtection: readBaseProtectionLive,
    readSpecializedQualification: ({ repository, prNumber, expectedHeadSha, expectedBaseSha, token }) =>
      verifySpecializedQualification({ repository, prNumber, headSha: expectedHeadSha,
        baseSha: expectedBaseSha, read: specializedGitHubReader(token) }),
    mergeExecutor: ghMergeExecutor,
  });

  if (!outcome.mergeInvoked) {
    console.error(`MERGE HELD: ${outcome.holds.join(', ')}`);
    return 1;
  }
  if (!outcome.merged) {
    // Attempted and refused — e.g. GitHub rejected an out-of-date head after the base advanced.
    console.error(`MERGE NOT COMPLETED: ${outcome.holds.join(', ')} (${outcome.error ?? 'no detail'})`);
    return 1;
  }
  console.log(`MERGED ${repository}#${prNumber} at ${expectedHeadSha} onto base ${expectedBaseSha}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
