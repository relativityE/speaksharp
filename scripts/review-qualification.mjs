#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { FULL_LANE_PATTERNS } from './ci-change-scope.mjs';

const FULL_SHA = /^[0-9a-f]{40}$/;

// Owner-selected #1674 handoff: reviewed source 985e45332313b2aaf27f9581e0df42be26e618df.
// These are trusted-base Git postimages, never loaded from a candidate manifest.
export const DOCUMENTATION_EVIDENCE_ADMISSION = Object.freeze({
  repository: 'relativityE/speaksharp', number: 1674,
  reviewedSource: '985e45332313b2aaf27f9581e0df42be26e618df',
  files: Object.freeze([
    Object.freeze({"path":".agent/workflows/pr-merge-workflow.md","oid":"6a0e8a9127e8a00c49b8fa8dfb55a97312015399","mode":"100644","size":11491}),
    Object.freeze({"path":"AGENTS.md","oid":"6adc37f6b874df6ea513e157f4b788b0ace5aa5c","mode":"100644","size":29891}),
    Object.freeze({"path":"README.md","oid":"793f8ce534980a7320ae50bd557c309a5d88ba7c","mode":"100644","size":16244}),
    Object.freeze({"path":"product_release/ARCHITECTURE.md","oid":"48aa2d5dcea5e790754547ebff574ff85dd1cd30","mode":"100644","size":26812}),
    Object.freeze({"path":"product_release/ENTITLEMENTS_AND_BILLING.md","oid":"de07d38ce125e686472016dbc3cae351ba762db0","mode":"100644","size":12084}),
    Object.freeze({"path":"product_release/EVIDENCE_INDEX.md","oid":"14af5505758f054683036cdfee2e224fa156f084","mode":"100644","size":60792}),
    Object.freeze({"path":"product_release/OPERATIONS_AND_SECURITY.md","oid":"597c259a314c8bd7e0fa8a4c992716f14828d988","mode":"100644","size":48016}),
    Object.freeze({"path":"product_release/PRODUCT_REQUIREMENTS.md","oid":"510662d2f8cc5c5a23c1abc25b36e460dd476245","mode":"100644","size":25659}),
    Object.freeze({"path":"product_release/PROGRESS_AND_NEXT_ACTION.md","oid":"538107fa8560f1fbdf32bd3e3c37b0a59b92f67d","mode":"100644","size":27269}),
    Object.freeze({"path":"product_release/QUALITY.md","oid":"697a015eddf84345e435b6453a5310cdd7718d67","mode":"100644","size":40229}),
    Object.freeze({"path":"product_release/README.md","oid":"414134476c46a3827af3f8f7634eb299e051d84a","mode":"100644","size":18306}),
    Object.freeze({"path":"product_release/RELEASE_PROCESS.md","oid":"fa0c5dbdd976090bdaf4f787b2b5c35898bb0ffc","mode":"100644","size":46686}),
    Object.freeze({"path":"product_release/RELEASE_STATUS.md","oid":"cb7ef279d39e6022002cfcff38d7135b254a4ee9","mode":"100644","size":54396}),
    Object.freeze({"path":"product_release/ROADMAP.md","oid":"f2ff24fa57fd6a3c879aba32c898019fa60fdf21","mode":"100644","size":22999}),
    Object.freeze({"path":"product_release/STT.md","oid":"74eedae8219d8e5a277838f7b646260a5800ff90","mode":"100644","size":28836}),
    Object.freeze({"path":"product_release/TESTER_OPERATIONS.md","oid":"b621fd3138d0a7f3687b21320440d54a85d6dd29","mode":"100644","size":22478}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/README.md","oid":"fb43f0782ece43a026b5468803f5d4db011f6ca2","mode":"100644","size":3232}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/SHA256SUMS","oid":"397561be488d0ba8a5d60bfbf4648988da6188fe","mode":"100644","size":1350}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/manifest.json","oid":"e167721969953d2ff0c4535af4b580f5ffb81b04","mode":"100644","size":5459}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.14bcb70c-b6f3-4ca8-8020-59a810217ac4.readback.log","oid":"8a2623b5ac22342f823675dbb51b6d990841e80e","mode":"100644","size":975}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.385b988b-a182-4bd7-b6f9-b6d08ec0e0c8.user-stage.readback.log","oid":"2faedceef162c3feec55185a2e05e0feb15125ea","mode":"100644","size":1380}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.4233c347-c344-4f9b-870d-2afe6e4f25b3.user-stage.readback.log","oid":"93bc75313c00a6ec8eb97c444fedc57020570c43","mode":"100644","size":1380}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.4c411373-7659-4d72-b523-df83a888f9e3.user-stage.readback.log","oid":"bf1cc7e3e8e2aeca807bc770c9d0fc8896ac3244","mode":"100644","size":1380}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.6b29d535-c093-4969-a149-2018e6dafd74.readback.log","oid":"48993631d27fe99141c0acc11ef6bdc0cd48e0dc","mode":"100644","size":2413}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.b87fff60-dc85-4a89-a820-77bd16c3d8d1.user-stage.readback.log","oid":"a7d6316f20dec432b9d23852817bb0b5cfe0f75c","mode":"100644","size":1455}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.e6d6e411-6273-481d-8df4-82f62ce79b62.user-stage.readback.log","oid":"96be83b9d8a66d1567d4769261ad3833fe2c0107","mode":"100644","size":1380}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.human-worksheet.md","oid":"26e664d96f445ca825637036de7727ffd7221b6b","mode":"100644","size":1155}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.readback-verdicts.json","oid":"32ccc2fcdfa07e141c3b6634ced495c269a2259e","mode":"100644","size":582}),
    Object.freeze({"path":"product_release/evidence/retained/2026-10-11-rwt-run1-38104864048-attempt-1/open-mic-first-session.receipt.json","oid":"725ff4415595e03fceda5ccdaefd79da8aebaca6","mode":"100644","size":21869}),
    Object.freeze({"path":"product_release/evidence/retained/documentation-clause-receiving-2026-10-28.json","oid":"1bad0cb5f298977921688c4a5f303eb739280f34","mode":"100644","size":6894004}),
    Object.freeze({"path":"product_release/evidence/stt/README.md","oid":"659040be5d64abaf34cc5b96a817e3eb6e12a26e","mode":"100644","size":4364}),
  ]),
});

// Exact #1599 postimages, including its archival path-portability correction.
// Historical verification source is archived as data; exact postimages are Git metadata only.
export const FINANCIAL_EVIDENCE_ADMISSION = Object.freeze({
  repository: 'relativityE/speaksharp', number: 1599,
  reviewedSource: '667adc54584d4dd69f5bda83c79df2adaa87c863',
  files: Object.freeze([
    Object.freeze({"path":"local-packets/1599-model-status-control/README.md","oid":"82b446d7b17f64e243d1245ddf5967289dd42154","mode":"100644","size":2927}),
    Object.freeze({"path":"local-packets/1599-model-status-control/edit.mjs","oid":"9942d9759b6ed2e09183fea1dff432212f1bb523","mode":"100644","size":1459}),
    Object.freeze({"path":"local-packets/1599-model-status-control/inspect-native.py","oid":"e02ed0ca701232bdfa37eacbdebcd1f93b409363","mode":"100644","size":723}),
    Object.freeze({"path":"local-packets/1599-model-status-control/native-receipts.json","oid":"058fbb2cb968b85d0cf66aee9aff08977064dc93","mode":"100644","size":3906}),
    Object.freeze({"path":"local-packets/1599-model-status-control/preserve-package.py","oid":"ac271ead1d1c58d30a069a4b437cd6893eaf7acf","mode":"100644","size":2442}),
    Object.freeze({"path":"local-packets/1599-model-status-control/verify-native-source.txt","oid":"aba182a343f8e4377f15577c2347a3c9520149bf","mode":"100644","size":6526}),
    Object.freeze({"path":"product_release/ROADMAP.md","oid":"1769c07635ead0df59990bcdb6fb949e182e0838","mode":"100644","size":23129}),
    Object.freeze({"path":"product_release/work_items/financial-analysis/FINANCIAL_MODEL_REVIEW_2026-10-12.md","oid":"5c5153087db6619e24b848b46b9c879e9bee932d","mode":"100644","size":21193}),
    Object.freeze({"path":"product_release/work_items/financial-analysis/SpeakSharp_Updated_Financial_Model_2026-10-12.xlsx","oid":"c78f60fa0383ae2461f209bdb96a0a50b2909f5e","mode":"100644","size":76656}),
  ]),
});

// #2141 is restricted to its 15 reviewed-scope postimages; exact-head review is independent.
// Source head records where the pins were taken, not a review approval.
const WHOLE_REPO_DOCUMENTATION_ADMISSION = Object.freeze({
  repository: 'relativityE/speaksharp', number: 2141, modifiedOnly: true,
  sourceHead: '2a2cbede1a421b354d7d353f9354f03be9009925',
  files: Object.freeze([
    Object.freeze({"path":".agent/workflows/canary-tests.md","oid":"e51cb928cc838810514fb86156bb1ed32ab95c3e","mode":"100644","size":1626}),
    Object.freeze({"path":".github/runbooks/PAID_CANARY_CUTOVER.md","oid":"d165323000b7cc36a707da0d0fc2fc5a518b0142","mode":"100644","size":2846}),
    Object.freeze({"path":"USER_GUIDE.md","oid":"7a426c99063e4693a77f316c9b9e2aed81381ed5","mode":"100644","size":3514}),
    Object.freeze({"path":"backend/supabase/howto-remote-supabase-deploy.md","oid":"c90625709beab750efc948ce8b5eb9fa40a5ebad","mode":"100644","size":948}),
    Object.freeze({"path":"product_release/ARCHITECTURE.md","oid":"c60c42f64ce895ca7890d9887c217969daf30ac1","mode":"100644","size":29879}),
    Object.freeze({"path":"product_release/ENTITLEMENTS_AND_BILLING.md","oid":"1cf2b54fc4ed4ccd0227946dbe30f6738566bfde","mode":"100644","size":13336}),
    Object.freeze({"path":"product_release/EVIDENCE_INDEX.md","oid":"4860a265f6c4c8b9592a0dbedb8a06d4a5b38da3","mode":"100644","size":62056}),
    Object.freeze({"path":"product_release/PRODUCT_REQUIREMENTS.md","oid":"9d40e8eeb45a621c04e7b7736c1708bbd7f56aa5","mode":"100644","size":34617}),
    Object.freeze({"path":"product_release/PROGRESS_AND_NEXT_ACTION.md","oid":"59f50f072aeda7cc7f89be23abc1b1d172049ba6","mode":"100644","size":29046}),
    Object.freeze({"path":"product_release/QUALITY.md","oid":"eea4e5ae632db6ddde9a1865ab8a190305fa6f80","mode":"100644","size":47043}),
    Object.freeze({"path":"product_release/RELEASE_PROCESS.md","oid":"d474d7f4d3fe1677cc6998ec8f6d3baeb02c0140","mode":"100644","size":48957}),
    Object.freeze({"path":"product_release/STT.md","oid":"ad62c1aade6e53c80a48e08d8d19f7890dd0c508","mode":"100644","size":31335}),
    Object.freeze({"path":"product_release/TESTER_GUIDE.md","oid":"645d7a0f618c556717257a0eb743cc7a981a8e76","mode":"100644","size":12321}),
    Object.freeze({"path":"tests/release/tester-instructions.test.ts","oid":"1e8823b9aa12faa6b7346b6efaf6055d37453b86","mode":"100644","size":4921}),
    Object.freeze({"path":"tools/cloud-test/nightly/README.md","oid":"27ca373274e2e55bdd2fd9bc06491ca66f64fa09","mode":"100644","size":13700})
  ]),
});

// #2163 (PO 2026-12-11): docs-only cleanup of exact deletions and archive moves. `files` pins each
// postimage at the reviewed head; `removed` pins each deleted path and each renamed-away old path by its
// base blob. A removed path qualifies only if it is absent at the head and its base blob matches the pin.
export const DOCUMENTATION_REMOVAL_ADMISSION = Object.freeze({
  repository: 'relativityE/speaksharp', number: 2163,
  sourceHead: '8a6e567dddf5132cced8b2d093357f8cf7f0bb0b',
  files: Object.freeze([
    Object.freeze({"path":"docs/model-evaluation-handover/README.md","oid":"b713c7f9cbfb87da6c13d2cb95846d08616d722d","mode":"100644","size":19122}),
    Object.freeze({"path":"product_release/EVIDENCE_INDEX.md","oid":"7f2c47d3cbc479a6872946eedfe6fc4b87cd5245","mode":"100644","size":62381}),
    Object.freeze({"path":"product_release/archive/superseded-work-2026-12-11/.agent/workflows/skills/code-review/SKILL.md","oid":"a636fc932ea5d21a6a2abc884b1c15ccca745bce","mode":"100644","size":568}),
    Object.freeze({"path":"product_release/archive/superseded-work-2026-12-11/docs/outcome4-d2-tip-retention-proposal.md","oid":"2a16262e115bff2fdf086648d6e59ef856972778","mode":"100644","size":6495}),
    Object.freeze({"path":"product_release/archive/superseded-work-2026-12-11/tools/cloud-test/nightly/review-prep/j4a-privacy-terminal.md","oid":"30ac0615218b3e0c1cc63c19ab7125e628564b61","mode":"100644","size":2075}),
    Object.freeze({"path":"product_release/archive/superseded-work-2026-12-11/tools/cloud-test/nightly/review-prep/j4a-signup-admission.md","oid":"0d5fb522cb681fbc47d64e2c8c6048f47c09455e","mode":"100644","size":2360}),
    Object.freeze({"path":"product_release/archive/superseded-work-2026-12-11/tools/cloud-test/nightly/review-prep/j4a-writer-loopback.md","oid":"9048e5d1cb16198b08a02da2cb537b699fefafd9","mode":"100644","size":1547}),
  ]),
  removed: Object.freeze([
    Object.freeze({"path":".agent/workflows/skills/code-review/SKILL.md","oid":"a636fc932ea5d21a6a2abc884b1c15ccca745bce","mode":"100644","size":568}),
    Object.freeze({"path":"docs/outcome4-d2-tip-retention-proposal.md","oid":"2a16262e115bff2fdf086648d6e59ef856972778","mode":"100644","size":6495}),
    Object.freeze({"path":"product_release/v4_work/V4_APP_PATH_PROOF_RUNBOOK.md","oid":"635b07b8c626853e812d3e5e8676b97ee7260e85","mode":"100644","size":255}),
    Object.freeze({"path":"product_release/v4_work/V4_COMPLETE_TEST_RUNBOOK.md","oid":"9b8bd894d74ae53a4015c147c3ad3f857b5593e8","mode":"100644","size":252}),
    Object.freeze({"path":"product_release/v4_work/V4_DECODE_ROOT_CAUSE_EXPERIMENT.md","oid":"556ab5e61b60b7779435c1fc183a2d0458ad8afc","mode":"100644","size":273}),
    Object.freeze({"path":"product_release/v4_work/V4_POSTHOG_READINESS_PROOF.md","oid":"4b5521de678ac941e89fccc760dfbf7cf6288459","mode":"100644","size":258}),
    Object.freeze({"path":"product_release/v4_work/V4_RECOVERY.md","oid":"26a38f2a3671eab36b732f6fe2725030fa6dd0ba","mode":"100644","size":213}),
    Object.freeze({"path":"product_release/work_items/J8_FEEDBACK_TRACE_PROOF.md","oid":"80ea8f8596ace79b7047a3f3679e7d3b7e25f95e","mode":"100644","size":226}),
    Object.freeze({"path":"product_release/work_items/P0_PRIVATE_STT_FINDINGS.md","oid":"429d10f548ef9302c0a2d0762c00ccecee000d63","mode":"100644","size":247}),
    Object.freeze({"path":"product_release/work_items/financial-analysis/FINANCIAL_MODEL_REVIEW_2026-09-05.md","oid":"a809737d09357a1f0923144f7f313e1d0b988743","mode":"100644","size":299}),
    Object.freeze({"path":"product_release/work_items/post-rwt-product-recommendations-2026-10-16.md","oid":"bac5904975fb52be6be65bd2fe2e751d6b7fd245","mode":"100644","size":307}),
    Object.freeze({"path":"tools/cloud-test/nightly/review-prep/j4a-privacy-terminal.md","oid":"30ac0615218b3e0c1cc63c19ab7125e628564b61","mode":"100644","size":2075}),
    Object.freeze({"path":"tools/cloud-test/nightly/review-prep/j4a-signup-admission.md","oid":"0d5fb522cb681fbc47d64e2c8c6048f47c09455e","mode":"100644","size":2360}),
    Object.freeze({"path":"tools/cloud-test/nightly/review-prep/j4a-writer-loopback.md","oid":"9048e5d1cb16198b08a02da2cb537b699fefafd9","mode":"100644","size":1547}),
  ]),
});

export function documentationEvidenceAdmission(repository, number) {
  return [DOCUMENTATION_EVIDENCE_ADMISSION, FINANCIAL_EVIDENCE_ADMISSION, WHOLE_REPO_DOCUMENTATION_ADMISSION,
    DOCUMENTATION_REMOVAL_ADMISSION]
    .find(profile => profile.repository === repository && profile.number === number) ?? null;
}

// A profile without `removed` accepts no removal evidence at all, so earlier carriers behave as before.
function pinnedRemovalsMatch(removed, removedEntries) {
  if (removed.length === 0) return removedEntries === undefined || (Array.isArray(removedEntries) && removedEntries.length === 0);
  if (!Array.isArray(removedEntries) || removedEntries.length !== removed.length) return false;
  const observed = new Map();
  for (const row of removedEntries) {
    if (!row || typeof row.path !== 'string' || observed.has(row.path)) return false;
    observed.set(row.path, row);
  }
  return removed.every(pin => {
    const actual = observed.get(pin.path);
    return actual?.absentAtHead === true && actual.type === 'blob' && actual.oid === pin.oid
      && actual.mode === pin.mode && Number.isSafeInteger(actual.size) && actual.size === pin.size;
  });
}

export function isPinnedDocumentationEvidence({
  repository, pullRequestNumber, currentSha, baseSha, changedFiles, documentationEvidence: evidence,
}) {
  const admission = documentationEvidenceAdmission(repository, pullRequestNumber);
  if (!admission || repository !== admission.repository || pullRequestNumber !== admission.number
      || !FULL_SHA.test(currentSha ?? '') || !FULL_SHA.test(baseSha ?? '')
      || !Array.isArray(changedFiles) || changedFiles.length !== admission.files.length + (admission.removed?.length ?? 0)
      || new Set(changedFiles).size !== changedFiles.length
      || evidence?.complete !== true || evidence.repository !== repository
      || evidence.number !== pullRequestNumber || evidence.headSha !== currentSha || evidence.baseSha !== baseSha
      || evidence.headRepository !== repository || evidence.baseRef !== 'main'
      || !FULL_SHA.test(evidence.treeSha ?? '') || !Array.isArray(evidence.entries)
      || evidence.entries.length !== admission.files.length) return false;
  const removed = admission.removed ?? [];
  const expected = new Map([...admission.files, ...removed].map(row => [row.path, row]));
  if (expected.size !== admission.files.length + removed.length) return false;
  if (!changedFiles.every(path => expected.has(path))) return false;
  if (!pinnedRemovalsMatch(removed, evidence.removedEntries)) return false;
  const observed = new Map();
  for (const row of evidence.entries) {
    if (!row || observed.has(row.path)) return false;
    observed.set(row.path, row);
  }
  return admission.files.every(pin => {
    const actual = observed.get(pin.path);
    return actual?.oid === pin.oid && actual.mode === pin.mode && actual.type === 'blob'
      && (!admission.modifiedOnly || actual.changeType === 'MODIFIED')
      && Number.isSafeInteger(actual.size) && actual.size === pin.size;
  });
}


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
  documentationEvidence,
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
  const namedDocumentationCarrier = documentationEvidenceAdmission(repository, pullRequestNumber) !== null;
  const pinnedDocumentation = isPinnedDocumentationEvidence({ repository, pullRequestNumber,
    currentSha: normalizedCurrent, baseSha, changedFiles: files, documentationEvidence });
  const reviewScope = namedDocumentationCarrier
    ? pinnedDocumentation ? 'pinned_product_release_documentation_evidence' : null
    : substantiveFiles.length > 0
    ? 'implementation'
    : canonicalDocumentationOnly || verifiedCandidateDocs ? 'canonical_product_release_documentation'
      : canonicalDocumentationWithTests ? 'canonical_product_release_documentation_with_tests'
      : testIntegrityOnly ? 'test_integrity'
        : humanTestEvidenceOnly ? 'human_test_evidence_documentation' : null;
  if (reviewScope === null) reasons.push('no_substantive_implementation');
  if (namedDocumentationCarrier && !pinnedDocumentation) reasons.push('pinned_documentation_postimages_unverified');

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
  const subject = result.reviewScope === 'pinned_product_release_documentation_evidence'
    ? 'pinned product-release documentation/evidence'
    : result.reviewScope === 'canonical_product_release_documentation'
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
