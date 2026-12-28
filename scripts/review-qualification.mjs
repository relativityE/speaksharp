#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { FULL_LANE_PATTERNS } from './ci-change-scope.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;

export const CANONICAL_PRODUCT_RELEASE_DOCUMENTS = Object.freeze([
  'product_release/ARCHITECTURE.md',
  'product_release/ENTITLEMENTS_AND_BILLING.md',
  'product_release/EVIDENCE_INDEX.md',
  'product_release/OPERATIONS_AND_SECURITY.md',
  'product_release/PRODUCT_REQUIREMENTS.md',
  'product_release/PROGRESS_AND_NEXT_ACTION.md',
  'product_release/QUALITY.md',
  'product_release/README.md',
  'product_release/RELEASE_PROCESS.md',
  'product_release/RELEASE_STATUS.md',
  'product_release/ROADMAP.md',
  'product_release/STT.md',
  'product_release/TESTER_GUIDE.md',
  'product_release/TESTER_OPERATIONS.md',
]);
const CANONICAL_PRODUCT_RELEASE_DOCUMENT_SET = new Set(CANONICAL_PRODUCT_RELEASE_DOCUMENTS);
/**
 * The guard test bound to each canonical document that has one (independent review of 970dd598). A document plus ITS
 * bound guard test is a documentation claim; any other test, fixture or helper beside it is not. Keep exact.
 */
const CANONICAL_DOCUMENT_GUARD_TESTS = Object.freeze({
  'product_release/RELEASE_STATUS.md': Object.freeze(['tests/config/mvpAcceptanceMap.test.ts']),
});

/**
 * Canonical product authorities are a reviewable documentation claim, not an implementation claim.
 * Keep this allowlist exact: archive/evidence/work-item prose and a fifteenth root document do not
 * gain a merge path merely by being Markdown under product_release/.
 */
export function isCanonicalProductReleaseDocument(file) {
  return typeof file === 'string' && CANONICAL_PRODUCT_RELEASE_DOCUMENT_SET.has(file);
}

/**
 * Human-test protocols and worksheets are reviewable evidence documentation, not implementation.
 * Admit only Markdown in this explicit evidence subtree, with canonical relative path segments.
 * This adds a scope, not an exemption: exact-head review, findings and freshness still apply.
 */
export function isHumanTestEvidenceDocument(file) {
  return typeof file === 'string'
    && file === file.trim()
    && /^product_release\/evidence\/human-test\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.md$/.test(file);
}

/**
 * A scope-only finding document is not implementation. Keep this predicate deliberately narrow:
 * release-qualification code must change an executable source, workflow, or repository configuration.
 *
 * #1430 fix-forward, Codex P1 `3991325303` — EXECUTABLE CONTROL FILES ARE IMPLEMENTATION.
 *
 * The whitelist named four root files and `.github/workflows/`, so a PR changing only
 * `.github/actions/setup-environment/action.yml` or `frontend/vite.config.mjs` could never qualify, even
 * with a clean exact-head review. Those are the paths the CI lane classifier already treats as full-lane
 * control changes, so the two predicates now share ONE list rather than disagreeing about what controls
 * the build. Prose and tests are still excluded first, whatever directory they sit in.
 */
export function isSubstantiveImplementationFile(file) {
  if (typeof file !== 'string' || file.trim() === '') return false;
  const path = file.trim();
  if (path.startsWith('docs/findings/')) return false;
  if (/\.(md|txt)$/i.test(path)) return false;
  if (/(^|\/)(__tests__|tests?)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) return false;
  return path.startsWith('frontend/src/')
    || path.startsWith('backend/')
    || FULL_LANE_PATTERNS.some((pattern) => pattern.test(path));
}

/**
 * #1543 PM RETURN `5896325560` — A REVIEWED TEST-INTEGRITY CHANGE HAS A SCOPE OF ITS OWN.
 *
 * Tests are excluded from `isSubstantiveImplementationFile` so that a test edit can never make a PR
 * "implementation". But a PR whose whole purpose is to correct a test oracle (#1543's Progress/Start
 * deadline, #1542's RWT fixture) then had no scope at all and could never qualify, however clean its
 * exact-head review. This scope is deliberately narrow: EVERY changed file must be executable test source —
 * a JS/TS family file under a `tests/` or `__tests__/` directory, or a `*.test.*` / `*.spec.*` file. Prose,
 * findings, fixtures and data, and any path outside test code keep the PR unscoped, so a docs-only,
 * scaffold or unknown change still cannot use it. It changes only the SCOPE question: the exact-head
 * review, zero findings, freshness and the protected CI lane are required exactly as before.
 */
const TEST_SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/;

export function isTestIntegrityFile(file) {
  if (typeof file !== 'string' || file.trim() === '' || file !== file.trim()) return false;
  // This exact, already-enrolled offline unittest is executable test source. Do not admit arbitrary Python paths.
  if (file === 'tools/cloud-test/tests/test_nightly_suite.py') return true;
  // #2227: that unittest's per-file count reporter, and one reviewed integer count per nightly test file. Exact paths only.
  if (file === 'tools/cloud-test/tests/nightly_test_counts.mjs') return true;
  if (/^tools\/cloud-test\/nightly\/test-counts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.count$/.test(file)) return true;
  if (file.startsWith('docs/') || !TEST_SOURCE_EXTENSION.test(file)) return false;
  return file.startsWith('tests/')
    || /(^|\/)__tests__\//.test(file)
    || /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
}

/**
 * Qualify an automated review without treating a zero finding count as the review itself.
 *
 * The caller must supply the current PR head and the SHA reported by the completed review. A review
 * of a scaffold or an older head is historical evidence, even when it found nothing.
 */
/**
 * #1430 P1 — A RECEIPT MUST BE FRESH, BECAUSE A REOPENED THREAD EMITS NO EVENT.
 *
 * GitHub emits no workflow event when a review thread is resolved or unresolved, so a green
 * qualification can outlive the state it described: reopen a P0/P1 thread after the run and the check
 * stays green until some unrelated event happens to re-fire it. No trigger list can close that, and
 * inventing one is not available.
 *
 * Freshness closes it without a webhook and without elevated credentials. A receipt states when it was
 * produced; a merge decision requires one produced immediately beforehand; anything older is stale and
 * disqualifies. A thread reopened after the receipt was written makes that receipt stale by
 * construction, so the merge must re-qualify and the reopen is then seen.
 *
 * This replaced an earlier attempt that held on unverifiable branch-protection enforcement. That
 * deadlocked every candidate, because `github.token` cannot read the admin surfaces and a PR-controlled
 * workflow must not be given `GH_PAT` — so the hold could never be cleared by anyone. Freshness is
 * something the release lane genuinely controls.
 */
export const RECEIPT_MAX_AGE_MS = 30 * 60 * 1000;

const RECORD_REPOSITORY = 'relativityE/speaksharp';
export const CANDIDATE_RECORD_PATH = /^product_release\/release-records\/[0-9a-f]{40}-candidate-run[1-9]\d*-[1-9]\d*\.json$/;
const RECORD_CARRIER_DOCS = new Set(['product_release/RELEASE_STATUS.md', 'product_release/ROADMAP.md']);

export function candidateRecordPaths(changedFiles) {
  const records = changedFiles.filter(path => CANDIDATE_RECORD_PATH.test(path));
  return records.length > 0 && records.length <= 8 && new Set(changedFiles).size === changedFiles.length
    && changedFiles.some(path => RECORD_CARRIER_DOCS.has(path))
    && changedFiles.every(path => RECORD_CARRIER_DOCS.has(path) || CANDIDATE_RECORD_PATH.test(path)) ? records : [];
}

export function evaluateReviewQualification({
  repository,
  pullRequestNumber,
  baseSha,
  candidateRecordEvidence,
  currentSha,
  reviewedSha,
  reviewStatus,
  findingCount,
  changedFiles,
  generatedAt,
  now = Date.now(),
  maxAgeMs = RECEIPT_MAX_AGE_MS,
} = {}) {
  const reasons = [];
  const normalizedCurrent = typeof currentSha === 'string' ? currentSha.toLowerCase() : '';
  const normalizedReviewed = typeof reviewedSha === 'string' ? reviewedSha.toLowerCase() : '';

  if (!FULL_SHA.test(normalizedCurrent)) reasons.push('current_sha_missing_or_invalid');
  if (!FULL_SHA.test(normalizedReviewed)) reasons.push('reviewed_sha_missing_or_invalid');
  if (reviewStatus !== 'completed') reasons.push(`review_not_completed:${reviewStatus ?? 'missing'}`);

  if (!Number.isInteger(findingCount) || findingCount < 0) {
    reasons.push('finding_count_missing_or_invalid');
  } else if (findingCount !== 0) {
    reasons.push(`open_findings:${findingCount}`);
  }

  const files = Array.isArray(changedFiles) ? changedFiles : [];
  const substantiveFiles = files.filter(isSubstantiveImplementationFile);
  const documentationFiles = files.filter(isCanonicalProductReleaseDocument);
  const canonicalDocumentationOnly = files.length > 0 && documentationFiles.length === files.length;
  const records = candidateRecordPaths(files);
  const verifiedCandidateDocs = repository === RECORD_REPOSITORY && FULL_SHA.test(normalizedCurrent)
    && FULL_SHA.test(baseSha ?? '') && records.length > 0
    && candidateRecordEvidence?.repository === repository
    && candidateRecordEvidence?.number === pullRequestNumber
    && candidateRecordEvidence?.headSha === normalizedCurrent && candidateRecordEvidence?.baseSha === baseSha
    && Array.isArray(candidateRecordEvidence?.paths) && candidateRecordEvidence.paths.length === records.length
    && records.every(path => candidateRecordEvidence.paths.includes(path));
  const testIntegrityOnly = files.length > 0 && files.every(isTestIntegrityFile);
  // #1796: a canonical product-release document together with ITS bound guard test is still a documentation claim.
  // Every file is a canonical document or a guard test bound to a canonical document in the same PR, with at least one
  // guard test; any other test, fixture or helper removes the scope. An implementation file keeps the implementation scope.
  const boundGuardTests = new Set(documentationFiles.flatMap((doc) => CANONICAL_DOCUMENT_GUARD_TESTS[doc] ?? []));
  const canonicalDocumentationWithTests = files.length > 0 && documentationFiles.length > 0
    && files.some((file) => boundGuardTests.has(file))
    && files.every((file) => isCanonicalProductReleaseDocument(file) || boundGuardTests.has(file));
  const humanTestEvidenceOnly = files.length > 0 && files.every(isHumanTestEvidenceDocument);
  const reviewScope = substantiveFiles.length > 0
    ? 'implementation'
    : canonicalDocumentationOnly || verifiedCandidateDocs ? 'canonical_product_release_documentation'
      : canonicalDocumentationWithTests ? 'canonical_product_release_documentation_with_tests'
      : testIntegrityOnly ? 'test_integrity'
        : humanTestEvidenceOnly ? 'human_test_evidence_documentation' : null;
  if (reviewScope === null) reasons.push('no_substantive_implementation');

  if (FULL_SHA.test(normalizedCurrent)
      && FULL_SHA.test(normalizedReviewed)
      && normalizedCurrent !== normalizedReviewed) {
    reasons.push('reviewed_sha_is_not_current_head');
  }

  /*
   * MISSING AND UNPARSEABLE ARE BOTH STALE, never "assume fresh". A receipt that cannot say when it was
   * produced cannot support a merge decision, and defaulting an absent timestamp to `now` is exactly
   * how a stale receipt would slip through.
   */
  const producedAt = Date.parse(String(generatedAt ?? ''));
  if (!Number.isFinite(producedAt)) {
    reasons.push('receipt_generated_at_missing_or_invalid');
  } else {
    const ageMs = now - producedAt;
    // A receipt from the future is not fresh either — it is a clock or a fabrication problem.
    if (ageMs < 0) reasons.push('receipt_generated_in_the_future');
    else if (ageMs > maxAgeMs) reasons.push(`receipt_stale:${Math.round(ageMs / 1000)}s`);
  }

  return {
    qualified: reasons.length === 0,
    generatedAt: Number.isFinite(producedAt) ? new Date(producedAt).toISOString() : null,
    reasons,
    currentSha: normalizedCurrent || null,
    reviewedSha: normalizedReviewed || null,
    reviewStatus: reviewStatus ?? null,
    findingCount: Number.isInteger(findingCount) ? findingCount : null,
    substantiveFiles,
    documentationFiles,
    reviewScope,
  };
}

export function formatReviewQualification(result) {
  const subject = result.reviewScope === 'canonical_product_release_documentation'
    ? 'canonical product-release documentation'
    : result.reviewScope === 'canonical_product_release_documentation_with_tests'
    ? 'canonical product-release documentation and its tests'
    : result.reviewScope === 'test_integrity' ? 'test-integrity'
    : result.reviewScope === 'human_test_evidence_documentation' ? 'human-test evidence documentation'
    : 'implementation';
  if (result.qualified && result.reviewEvidence === 'identical_patch') {
    return `REVIEW-QUALIFIED: original review of ${result.reviewedSha} covers the identical ${subject} patch at ${result.currentSha}`;
  }
  return result.qualified
    ? `REVIEW-QUALIFIED: completed zero-finding review covers current ${subject} head ${result.currentSha}`
    : `NOT REVIEW-QUALIFIED: ${result.reasons.join(', ')}`;
}

function main() {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('usage: node scripts/review-qualification.mjs <review-receipt.json>');
    process.exit(2);
  }

  let input;
  try {
    input = JSON.parse(readFileSync(inputPath, 'utf8'));
  } catch (error) {
    console.error(`NOT REVIEW-QUALIFIED: unreadable input (${error instanceof Error ? error.message : String(error)})`);
    process.exit(1);
  }

  const result = evaluateReviewQualification(input);
  console.log(formatReviewQualification(result));
  if (!result.qualified) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
