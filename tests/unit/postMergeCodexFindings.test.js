/**
 * #1430 fix-forward — the three Codex P1s that landed on #1430 AFTER it merged, and #1438's follow-ups.
 *
 *   `3991325303` — executable control files were not "substantive", so a control-only PR could never qualify.
 *   `3991388525` — a RESOLVED same-head P0/P1 stopped counting, so resolving a blocker bypassed re-review.
 *   `3991388531`, `3992215898`, `3992367735`, `3992467525` — every binding that read generated comment TEXT
 *                  (a prefix, abbreviation resolution, any full SHA, the designated field) was steerable.
 *   PM DECISION `5639300027` (option C) — completion binds only through a review object's full `commit.oid` or
 *                  Codex's structured review-summary system metadata, and never clears a P0/P1.
 *   `3992603040` (PM DECISION `5639821873`) — the metadata is the SECURITY review's; the code review must complete.
 *   `3992907765` (PM RETURN `5639978861`) — a completed Code Review row for head A must not vouch for head B: both
 *                  automatic reviews must complete for THIS head's Ready trigger, bound by GitHub's lifecycle record.
 *   #1432 PM RETURN `5652158578` — GitHub cannot dismiss a COMMENTED review, so an exact-head P1 the PM reclassified as
 *                  P2 had no reachable clearing surface. One owner-authorized, machine-readable disposition on the
 *                  finding's own resolved thread now makes it advisory; everything short of that still blocks.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateReviewQualification, isSubstantiveImplementationFile } from '../../scripts/review-qualification.mjs';
import {
  buildReviewReceipt, HEAD_REF_HISTORY_PAGE_SIZE, P2_TRANSFER_TARGETS, PULL_REQUEST_REVIEW_QUERY, readPullRequest,
  REVIEW_DISPOSITION_MARKER, reviewStateDiagnostic,
} from '../../scripts/collect-review-qualification.mjs';

/** The reviewed head, a different commit ground to share its footer, and unrelated heads. */
const HEAD = `0cb6b1ebaa${'b'.repeat(30)}`;
const COLLIDER = `0cb6b1ebaa${'c'.repeat(30)}`;
const FOOTER = HEAD.slice(0, 10);
const OLDER_HEAD = 'e'.repeat(40);
const OTHER_HEAD = 'f'.repeat(40);
const REPO = 'relativityE/speaksharp';
const PR = 1500;
const bot = { login: 'chatgpt-codex-connector' };
const human = { login: 'relativityE' };
const at = (minute) => `2026-09-11T16:${String(minute).padStart(2, '0')}:00Z`;
/** The PR was marked ready at minute 20; by default the branch last moved at minute 10 and both reviews finished at 24. */
const READY_AT = at(20);

/** Codex's clean result comment. Its text is never identity; `footer` is what its marker prints. */
const cleanResult = (footer, createdAt = at(25), author = bot) => ({
  id: `clean-${footer}-${createdAt}`, author, authorAssociation: 'NONE', createdAt,
  body: `Codex Review: Didn't find any major issues. Swish!\n\n**Reviewed commit:** \`${footer}\``,
});

/** A summary table row as Codex renders it. `commit` is its abbreviated DISPLAY commit, never identity. */
const completed = (when = at(24)) => `✅ **Completed** <relative-time datetime="${when}">${when}</relative-time>`;
const reviewRow = (label, { status = completed(), commit = HEAD.slice(0, 7), trigger = 'Draft marked ready' } = {}) =>
  `| ${label} | ${status} | \`${commit}\` | ${trigger} |`;
const codeRow = (options) => reviewRow('📝 **Code Review**', options);
const securityRow = (options) => reviewRow('🔒 **Security Review**', options);

/** Codex's review-summary comment, carrying the structured system metadata option C binds through. */
const summaryBody = ({ meta = {}, raw = null, marker = true, blocks = 1, codeRows = null, securityRows = null } = {}) => {
  const json = raw ?? JSON.stringify({
    blockingSeverityThreshold: 'P0', headSha: HEAD, mergeGateEnabled: false, pullRequestNumber: PR, repository: REPO,
    status: 'completed', ...meta,
  });
  const block = `<!-- codex-security-review:v1 ${json} -->`;
  return [
    marker ? '<!-- codex-pull-request-review-summary -->' : '',
    ...Array.from({ length: blocks }, () => block),
    '## Codex Review Summary',
    '| Review | Status | Commit | Review trigger |',
    '| --- | --- | --- | --- |',
    ...(codeRows ?? [codeRow()]),
    ...(securityRows ?? [securityRow()]),
  ].join('\n');
};
const summary = (options = {}, author = bot) => ({
  id: `summary-${JSON.stringify(options)}-${author.login}`, author, authorAssociation: 'NONE', createdAt: at(26),
  body: summaryBody(options),
});

const codexReview = (sha, submittedAt, { state = 'COMMENTED', body = '### 💡 Codex Review\n\nHere are some automated review suggestions.' } = {}) => ({
  author: bot, state, commit: { oid: sha }, submittedAt, body,
});
const findingThread = ({ sha = HEAD, isResolved, reviewState = 'COMMENTED' }) => ({
  isResolved,
  comments: {
    nodes: [{
      author: bot, body: '**P1 Badge** A release finding',
      commit: { oid: sha }, originalCommit: { oid: sha },
      pullRequestReview: { state: reviewState, commit: { oid: sha } },
    }],
    pageInfo: { hasPreviousPage: false },
  },
});

/**
 * A pull request as `readPullRequest()` returns it, including GitHub's lifecycle record: the Ready events on the
 * timeline and the branch's moves from the activity log (full SHAs). `moves` defaults to "the head was pushed at 10".
 */
const pullRequest = ({
  head = HEAD, reviews = [], threads = [], comments = [], commentsTruncated = false,
  files = ['scripts/review-qualification.mjs'],
  readyEvents, noTimeline = false, moves, historyComplete = true, noHistory = false,
} = {}) => ({
  number: PR,
  headRefOid: head,
  baseRefName: 'main',
  baseRefOid: 'd'.repeat(40),
  baseRepository: { nameWithOwner: REPO },
  files: { nodes: files.map((path) => ({ path })), pageInfo: { hasNextPage: false } },
  reviews: { nodes: reviews, pageInfo: { hasPreviousPage: false } },
  reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false } },
  comments: { nodes: comments, pageInfo: { hasPreviousPage: commentsTruncated } },
  ...(noTimeline ? {} : { timelineItems: { nodes: (readyEvents ?? [READY_AT]).map((createdAt) => ({ createdAt })) } }),
  headRefHistory: noHistory ? null : { complete: historyComplete, moves: moves ?? [{ after: head, timestamp: at(10) }] },
});
const receiptFor = (pr) => buildReviewReceipt({ pullRequest: pr, expectedHeadSha: pr.headRefOid });
const holds = (label, pr) => {
  const receipt = receiptFor(pr);
  expect({ label, qualified: receipt.qualified, evidence: receipt.reviewEvidence }).toEqual({ label, qualified: false, evidence: null });
};

describe('#1430 fix-forward `3991325303` — executable control files are substantive implementation', () => {
  it('CASUALTY: control files that force the full CI lane count as implementation', () => {
    for (const path of [
      '.github/actions/setup-environment/action.yml',
      'frontend/vite.config.mjs',
      'frontend/vitest.config.mjs',
      'tsconfig.json',
      'playwright.config.ts',
      'frontend/tailwind.config.js',
      'tools/cloud-test/progress-numeric/progress-numeric.cjs',
      'tools/cloud-test/scripts/install_browser.py',
    ]) {
      expect({ path, substantive: isSubstantiveImplementationFile(path) }).toEqual({ path, substantive: true });
    }
  });

  it('CASUALTY: a clean exact-head review of a control-file-only PR qualifies', () => {
    const result = evaluateReviewQualification({
      currentSha: HEAD, reviewedSha: HEAD, reviewStatus: 'completed', findingCount: 0,
      changedFiles: ['.github/actions/setup-environment/action.yml'], generatedAt: new Date().toISOString(),
    });
    expect(result.reasons).not.toContain('no_substantive_implementation');
    expect(result.qualified).toBe(true);
  });

  it('CONTROL: prose and tests alone are still not implementation', () => {
    for (const path of [
      '.github/PULL_REQUEST_TEMPLATE.md', 'docs/findings/final-release-qualification.md',
      'tests/unit/finalReleaseQualification.test.js', 'frontend/src/components/__tests__/Navigation.component.test.tsx',
      'tools/cloud-test/config/test-config.v1.json',
      'tools/cloud-test/tests/test_release_gate.py',
      'tools/cloud-test/tests/fixtures/full-request.json',
      'tools/cloud-test/scripts/fixtures/example.py',
    ]) {
      expect({ path, substantive: isSubstantiveImplementationFile(path) }).toEqual({ path, substantive: false });
    }
  });
});

describe('#1430 fix-forward `3991388525` — a resolved same-head blocker clears only through an authorized dismissal', () => {
  it('CASUALTY: a RESOLVED same-head Codex P1 blocks, even beside exact completed summary metadata', () => {
    const receipt = receiptFor(pullRequest({ threads: [findingThread({ isResolved: true })], comments: [summary()] }));
    expect(receipt.findingCount).toBe(1);
    expect(receipt.qualified).toBe(false);
  });

  it('CASUALTY: no clean comment clears it — abbreviated or full marker', () => {
    for (const footer of [FOOTER, HEAD]) {
      const receipt = receiptFor(pullRequest({
        threads: [findingThread({ isResolved: true })],
        comments: [cleanResult(footer), summary()],
      }));
      expect({ footer, findingCount: receipt.findingCount }).toEqual({ footer, findingCount: 1 });
    }
  });

  it('CONTROL: a resolved finding inside an authorized DISMISSED review does not block', () => {
    const receipt = receiptFor(pullRequest({
      reviews: [codexReview(HEAD, at(5), { state: 'DISMISSED' })],
      threads: [findingThread({ isResolved: true, reviewState: 'DISMISSED' })],
      comments: [summary()],
    }));
    expect(receipt.findingCount).toBe(0);
    expect(receipt.qualified).toBe(true);
  });

  it('CONTROL: an UNRESOLVED same-head P1 blocks even when its review was dismissed', () => {
    const receipt = receiptFor(pullRequest({
      threads: [findingThread({ isResolved: false, reviewState: 'DISMISSED' })],
      comments: [summary()],
    }));
    expect(receipt.findingCount).toBe(1);
  });

  it('CONTROL: a resolved P1 from an OLDER head is historical and does not block the new head', () => {
    const receipt = receiptFor(pullRequest({
      threads: [findingThread({ sha: OLDER_HEAD, isResolved: true })],
      comments: [summary()],
    }));
    expect(receipt.findingCount).toBe(0);
    expect(receipt.qualified).toBe(true);
  });

  it("the live read selects each thread comment's review state", () => {
    expect(PULL_REQUEST_REVIEW_QUERY).toContain('pullRequestReview{state commit{oid}}');
  });
});

describe('#1432 PM RETURN `5652158578` — an owner-authorized P2 disposition is the only other same-head clearing surface', () => {
  const FINDING_ID = 3999104209;
  const disposition = (overrides = {}, { raw = null } = {}) => `<!-- ${REVIEW_DISPOSITION_MARKER} ${raw ?? JSON.stringify({
    head: HEAD, findingCommentId: FINDING_ID, classification: 'P2', transferTarget: '#1399', ...overrides,
  })} -->`;
  let replyId = 5_000;
  /** A reply on the finding's thread, as GitHub returns it: its own review is COMMENTED at the same head. */
  const reply = (body, { authorAssociation = 'OWNER', author = human } = {}) => ({
    databaseId: (replyId += 1), author, authorAssociation, body,
    commit: { oid: HEAD }, originalCommit: { oid: HEAD }, pullRequestReview: { state: 'COMMENTED', commit: { oid: HEAD } },
  });
  const codexFinding = (databaseId = FINDING_ID) => ({
    databaseId, author: bot, authorAssociation: 'NONE', body: '**<sub><sub>![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)</sub></sub>  A release finding',
    commit: { oid: HEAD }, originalCommit: { oid: HEAD }, pullRequestReview: { state: 'COMMENTED', commit: { oid: HEAD } },
  });
  const disposedThread = ({ isResolved = true, replies = [reply(`PM classification: P2, transferred to #1399.\n\n${disposition()}`)], findings = [codexFinding()] } = {}) => ({
    isResolved,
    comments: { nodes: [...findings, ...replies], pageInfo: { hasPreviousPage: false } },
  });
  /** GitHub-realistic: Codex's inline finding lives inside a COMMENTED review object at this exact head. */
  const prWith = ({ threads, comments = [] }) => pullRequest({ reviews: [codexReview(HEAD, at(24))], threads, comments: [summary(), ...comments] });

  it('CONTROL: a resolved exact-head P1 in a COMMENTED review, disposed of as P2 by the owner, is advisory and qualifies', () => {
    const receipt = receiptFor(prWith({ threads: [disposedThread()] }));
    expect(receipt).toMatchObject({ qualified: true, findingCount: 0, advisoryFindingCount: 1, p2DispositionFindingIds: [FINDING_ID] });
    expect(P2_TRANSFER_TARGETS).toEqual(['#1399', '#1491']); // historical ledger + the current catch-all (2026-09-24)
  });

  const blocked = (label, pr) => {
    const receipt = receiptFor(pr);
    expect({ label, qualified: receipt.qualified, findingCount: receipt.findingCount, disposed: receipt.p2DispositionFindingIds })
      .toEqual({ label, qualified: false, findingCount: 1, disposed: [] });
  };

  it.each([
    ['an open thread', { isResolved: false }],
    ['no disposition at all', { replies: [] }],
    ['free-form owner text without the marker', { replies: [reply('PM classification: **P2**, transferred to #1399 for head 16596bdd0.')] }],
    ['a stale head', { replies: [reply(disposition({ head: OLDER_HEAD }))] }],
    ['an abbreviated head', { replies: [reply(disposition({ head: HEAD.slice(0, 10) }))] }],
    ['another finding comment', { replies: [reply(disposition({ findingCommentId: FINDING_ID + 1 }))] }],
    ['a finding id written as text', { replies: [reply(disposition({ findingCommentId: String(FINDING_ID) }))] }],
    ['a member, not the owner', { replies: [reply(disposition(), { authorAssociation: 'MEMBER' })] }],
    ['a collaborator, not the owner', { replies: [reply(disposition(), { authorAssociation: 'COLLABORATOR' })] }],
    ['a marker written by Codex', { replies: [reply(disposition(), { author: bot, authorAssociation: 'OWNER' })] }],
    ['a missing transfer target', { replies: [reply(disposition({}, { raw: JSON.stringify({ head: HEAD, findingCommentId: FINDING_ID, classification: 'P2' }) }))] }],
    ['an unknown transfer target', { replies: [reply(disposition({ transferTarget: '#1500' }))] }],
    ['a P1 classification', { replies: [reply(disposition({ classification: 'P1' }))] }],
    ['a P0 classification', { replies: [reply(disposition({ classification: 'P0' }))] }],
    ['a claimed fix instead of a classification', { replies: [reply(disposition({ classification: 'FIXED' }))] }],
    ['a lower-case classification', { replies: [reply(disposition({ classification: 'p2' }))] }],
    ['an extra field', { replies: [reply(disposition({ fixed: true }))] }],
    ['malformed JSON', { replies: [reply(disposition({}, { raw: '{head: "x"}' }))] }],
    ['a duplicate valid marker', { replies: [reply(disposition()), reply(disposition())] }],
    ['a conflicting P1 marker', { replies: [reply(disposition()), reply(disposition({ classification: 'P1' }))] }],
    ['a second, malformed mention of the marker', { replies: [reply(`${disposition()}\n${REVIEW_DISPOSITION_MARKER} pending`)] }],
    ['one marker for a thread holding two exact-head findings', { findings: [codexFinding(), codexFinding(FINDING_ID + 7)] }],
  ])('CASUALTY: %s leaves the finding blocking', (label, thread) => {
    // Asserts through `blocked()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    blocked(label, prWith({ threads: [disposedThread(thread)] }));
  });

  it('CASUALTY: a valid disposition in top-level PR text never reaches the thread', () => {
    // Asserts through `blocked()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    blocked('top-level text', prWith({
      threads: [disposedThread({ replies: [] })],
      comments: [{ id: 'top-level', author: human, authorAssociation: 'OWNER', createdAt: at(30), body: disposition() }],
    }));
  });

  it('CONTROL: disposing of one thread does not mask another exact-head P1', () => {
    const other = { ...disposedThread({ replies: [], findings: [codexFinding(FINDING_ID + 11)] }) };
    const receipt = receiptFor(prWith({ threads: [disposedThread(), other] }));
    expect(receipt).toMatchObject({ qualified: false, findingCount: 1, p2DispositionFindingIds: [FINDING_ID] });
  });

  it('CONTROL: the no-masking rule for fixes stands — an undisposed resolved same-head P1 still needs a new head', () => {
    // Asserts through `blocked()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    blocked('resolved, no disposition', prWith({ threads: [findingThread({ isResolved: true })] }));
  });

  it("the live read selects each thread comment's id and GitHub author association", () => {
    expect(PULL_REQUEST_REVIEW_QUERY).toContain('comments(last:100){nodes{databaseId author{login} authorAssociation body commit{oid}');
  });
});

describe('#1438 exact-head completion — a review object, or trusted summary metadata bound to this head\'s Ready trigger', () => {
  it('CASUALTY: a clean comment with only the normal 10-character footer and no system metadata holds', () => {
    const receipt = receiptFor(pullRequest({ comments: [cleanResult(FOOTER)] }));
    expect(receipt).toMatchObject({ qualified: false, reviewEvidence: null });
    expect(receipt.reasons).toContain('review_not_completed:missing');
  });

  it('CASUALTY: a full SHA in prose, a requester-steered marker, or a human-authored attestation holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      'full head in prose': { ...cleanResult(FOOTER), body: `Codex Review: Didn't find any major issues at ${HEAD}.` },
      'Codex comment with a full designated marker (`3992467525`)': cleanResult(HEAD),
      'human comment with a full marker': cleanResult(HEAD, at(25), human),
      'human-authored copy of the summary metadata': summary({}, human),
    };
    for (const [label, comment] of Object.entries(cases)) holds(label, pullRequest({ comments: [comment] }));
  });

  it("CASUALTY (`3992467525`): review A's comment printing colliding B in the designated field does not qualify B", () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    holds('A prints B', pullRequest({ head: COLLIDER, comments: [cleanResult(COLLIDER), summary({ meta: { headSha: HEAD } })] }));
  });

  it('CASUALTY: metadata for another head, repository or PR, malformed, duplicated, or not completed holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      'another head': { meta: { headSha: COLLIDER } },
      'abbreviated head': { meta: { headSha: FOOTER } },
      'uppercase head': { meta: { headSha: HEAD.toUpperCase() } },
      'another repository': { meta: { repository: 'someone/else' } },
      'another pull request': { meta: { pullRequestNumber: PR + 1 } },
      'pull request number as a string': { meta: { pullRequestNumber: String(PR) } },
      'status running': { meta: { status: 'running' } },
      'status missing': { raw: JSON.stringify({ headSha: HEAD, repository: REPO, pullRequestNumber: PR }) },
      'malformed JSON': { raw: `{"headSha":"${HEAD}","status":"completed"` },
      'metadata is an array': { raw: JSON.stringify([{ headSha: HEAD, status: 'completed' }]) },
      'duplicated block': { blocks: 2 },
      'no summary marker': { marker: false },
    };
    for (const [label, options] of Object.entries(cases)) holds(label, pullRequest({ comments: [summary(options)] }));
  });

  it('CASUALTY: two summary comments each carrying a block is duplicated metadata, and holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    holds('two summaries', pullRequest({ comments: [summary(), { ...summary(), id: 'second-summary' }] }));
  });

  it('CASUALTY (`3992603040`): a Code Review row that did not complete holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      failed: [codeRow({ status: '❌ **Failed**' })],
      cancelled: [codeRow({ status: '⛔ **Cancelled**' })],
      running: [codeRow({ status: '🔄 **Running** since 2026-09-11T16:21:00Z' })],
      'unknown state': [codeRow({ status: '❔ **Queued**' })],
      missing: [],
      duplicated: [codeRow(), codeRow()],
      'completed and failed rows together': [codeRow(), codeRow({ status: '❌ **Failed**' })],
      'malformed label': [`| **Code Review** | ${completed()} | \`${HEAD.slice(0, 7)}\` | Draft marked ready |`],
      'malformed row (no status cell)': ['| 📝 **Code Review** |'],
      'Completed only in a later cell': [`| 📝 **Code Review** | ❌ **Failed** | ${completed()} | Draft marked ready |`],
      'Completed with no readable time': [codeRow({ status: '✅ **Completed**' })],
    };
    for (const [label, codeRows] of Object.entries(cases)) holds(label, pullRequest({ comments: [summary({ codeRows })] }));
  });

  it('CASUALTY: a Security Review row that is not a completed row of the same trigger holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      missing: [],
      running: [securityRow({ status: '🔄 **Running** since 2026-09-11T16:21:00Z' })],
      duplicated: [securityRow(), securityRow()],
      'PR-opened trigger': [securityRow({ trigger: 'PR opened' })],
      'display commit for another head': [securityRow({ commit: 'fffffff' })],
    };
    for (const [label, securityRows] of Object.entries(cases)) holds(label, pullRequest({ comments: [summary({ securityRows })] }));
  });

  it('CASUALTY (`3992907765`): a stale Completed Code Review row for head A beside exact security metadata for head B holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    holds('stale code row for A', pullRequest({
      head: OTHER_HEAD,
      moves: [{ after: OTHER_HEAD, timestamp: at(10) }],
      comments: [summary({
        meta: { headSha: OTHER_HEAD },
        codeRows: [codeRow({ commit: OLDER_HEAD.slice(0, 7) })],
        securityRows: [securityRow({ commit: OTHER_HEAD.slice(0, 7) })],
      })],
    }));
    // The control that used to qualify: a Completed row whose display commit is not this head.
    holds('display commit deadbee', pullRequest({ comments: [summary({ codeRows: [codeRow({ commit: 'deadbee' })] })] }));
  });

  it('CASUALTY (`3992907765`): prefix-colliding A was reviewed, then B was pushed after the Ready event — B does not qualify', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    holds('collider pushed after Ready', pullRequest({
      head: COLLIDER,
      moves: [{ after: HEAD, timestamp: at(10) }, { after: COLLIDER, timestamp: at(22) }],
      comments: [summary({ meta: { headSha: COLLIDER } })],
    }));
  });

  it('CASUALTY: ANY branch move after the Ready event holds — away-and-back and a re-push of the same head included', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      'away and back': [{ after: HEAD, timestamp: at(10) }, { after: OLDER_HEAD, timestamp: at(21) }, { after: HEAD, timestamp: at(22) }],
      're-push of the same head after Ready': [{ after: HEAD, timestamp: at(10) }, { after: HEAD, timestamp: at(22) }],
    };
    for (const [label, moves] of Object.entries(cases)) holds(label, pullRequest({ moves, comments: [summary()] }));
  });

  it('CASUALTY (`3993066903`): a branch move TIED with the Ready event cannot establish ordering, and holds', () => {
    // Declared here so the lint rule sees an assertion; the checks run through `holds()`.
    expect.hasAssertions();
    // Collider B pushed in the same second as Ready: equality cannot prove the push preceded Ready.
    holds('collider push tied to Ready', pullRequest({
      head: COLLIDER,
      moves: [{ after: HEAD, timestamp: at(10) }, { after: COLLIDER, timestamp: READY_AT }],
      comments: [summary({ meta: { headSha: COLLIDER } })],
    }));
    // The same head re-pushed in the Ready second is still a move that cannot be ordered against Ready.
    holds('same-head re-push tied to Ready', pullRequest({
      moves: [{ after: HEAD, timestamp: at(10) }, { after: HEAD, timestamp: READY_AT }],
      comments: [summary()],
    }));
  });

  it('CONTROL (`3993066903`): a push one second before Ready, no later move, both trigger reviews complete, exact metadata, zero P0/P1 — qualifies', () => {
    const receipt = receiptFor(pullRequest({
      readyEvents: ['2026-09-11T16:20:01Z'],
      moves: [{ after: HEAD, timestamp: '2026-09-11T16:20:00Z' }],
      comments: [summary()],
    }));
    expect(receipt).toMatchObject({ qualified: true, reviewEvidence: 'codex_summary_metadata', reviewedSha: HEAD, findingCount: 0 });
  });

  it('CASUALTY: completions from a manual request, or rows completed before the Ready event, do not use this fallback', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    holds('manual-request code row', pullRequest({ comments: [summary({ codeRows: [codeRow({ trigger: 'Manual request' })] })] }));
    holds('code row completed before Ready', pullRequest({ comments: [summary({ codeRows: [codeRow({ status: completed(at(15)) })] })] }));
    holds('security row completed before Ready', pullRequest({ comments: [summary({ securityRows: [securityRow({ status: completed(at(15)) })] })] }));
    holds('an earlier Ready event only', pullRequest({ readyEvents: [at(5), at(25)], comments: [summary()] }));
  });

  it('CASUALTY: missing, truncated, ambiguous or unreadable lifecycle evidence holds', () => {
    // Asserts through `holds()`; declared here so the lint rule and the runner both see it.
    expect.hasAssertions();
    const cases = {
      'no timeline read': { noTimeline: true },
      'no Ready event': { readyEvents: [] },
      'unreadable Ready time': { readyEvents: ['not-a-time'] },
      'no branch history': { noHistory: true },
      'branch history truncated': { historyComplete: false },
      'empty branch history': { moves: [] },
      'another commit was the head at Ready': { moves: [{ after: OLDER_HEAD, timestamp: at(10) }] },
      'head only pushed after Ready': { moves: [{ after: HEAD, timestamp: at(22) }] },
      'ambiguous head at Ready': { moves: [{ after: HEAD, timestamp: at(10) }, { after: OLDER_HEAD, timestamp: at(10) }] },
      'unreadable move time': { moves: [{ after: HEAD, timestamp: 'not-a-time' }] },
    };
    for (const [label, lifecycle] of Object.entries(cases)) holds(label, pullRequest({ ...lifecycle, comments: [summary()] }));
  });

  it('CASUALTY: exact completed metadata plus a live P0/P1 on ANY result surface holds', () => {
    const cases = {
      'unresolved review thread': { threads: [findingThread({ isResolved: false })] },
      'resolved same-head review thread': { threads: [findingThread({ isResolved: true })] },
      'finding in a review body': { reviews: [codexReview(HEAD, at(5), { body: '**P1 Badge** finding in the body' })] },
      'CHANGES_REQUESTED review': { reviews: [codexReview(HEAD, at(5), { state: 'CHANGES_REQUESTED' })] },
      'finding issue comment': { extraComments: [{ ...cleanResult(FOOTER), body: `**P1 Badge** finding\n\n**Reviewed commit:** \`${FOOTER}\`` }] },
    };
    for (const [label, { threads = [], reviews = [], extraComments = [] }] of Object.entries(cases)) {
      const receipt = receiptFor(pullRequest({ threads, reviews, comments: [summary(), ...extraComments] }));
      expect({ label, qualified: receipt.qualified, blocked: receipt.findingCount > 0 || receipt.reasons.length > 0 })
        .toEqual({ label, qualified: false, blocked: true });
    }
  });

  it('CASUALTY: exact completed metadata on an incomplete comment read holds', () => {
    const receipt = receiptFor(pullRequest({ comments: [summary()], commentsTruncated: true }));
    expect(receipt.qualified).toBe(false);
    expect(receipt.reasons).toContain('issue_comments_incomplete');
  });

  it('CASUALTY (`3993098954`): a row prefix that another commit on the branch shares cannot name the head — A completing after B\'s Ready holds', () => {
    // Declared here so the lint rule sees an assertion; the checks run through `holds()`.
    expect.hasAssertions();
    // A (`HEAD`) was the head earlier; B (`COLLIDER`) shares its first 10 characters and was the head at Ready. A's
    // in-flight code review completing after B's Ready prints the same display commit a review of B would.
    const collidingHistory = [{ after: HEAD, timestamp: at(5) }, { after: COLLIDER, timestamp: at(10) }];
    const colliding = (options) => pullRequest({
      head: COLLIDER, moves: collidingHistory,
      comments: [cleanResult(FOOTER), summary({ meta: { headSha: COLLIDER }, ...options })],
    });
    const distinct = COLLIDER.slice(0, 11);
    holds('both rows print the shared 7-character prefix', colliding());
    holds('code row prints the shared prefix', colliding({ securityRows: [securityRow({ commit: distinct })] }));
    holds('security row prints the shared prefix', colliding({ codeRows: [codeRow({ commit: distinct })] }));
    holds('rows print the shared 10-character prefix', colliding({
      codeRows: [codeRow({ commit: FOOTER })], securityRows: [securityRow({ commit: FOOTER })],
    }));
  });

  it('CONTROL (`3993098954`): exact B was the branch head before Ready, never moved after, both rows name only B on the branch, metadata names full B, zero P0/P1 — qualifies', () => {
    const distinct = COLLIDER.slice(0, 11);
    const receipt = receiptFor(pullRequest({
      head: COLLIDER,
      moves: [{ after: HEAD, timestamp: at(5) }, { after: COLLIDER, timestamp: at(10) }],
      comments: [cleanResult(FOOTER), summary({
        meta: { headSha: COLLIDER }, codeRows: [codeRow({ commit: distinct })], securityRows: [securityRow({ commit: distinct })],
      })],
    }));
    expect(receipt).toMatchObject({
      qualified: true, reviewEvidence: 'codex_summary_metadata', reviewedSha: COLLIDER, findingCount: 0, reviewStatus: 'completed',
    });
    expect(receiptFor(pullRequest({ comments: [summary()] }))).toMatchObject({ qualified: true, reviewEvidence: 'codex_summary_metadata' });
  });

  it('CONTROL: metadata that omits the optional repository and PR fields still binds the exact head', () => {
    const receipt = receiptFor(pullRequest({ comments: [summary({ raw: JSON.stringify({ headSha: HEAD, status: 'completed' }) })] }));
    expect(receipt).toMatchObject({ qualified: true, reviewEvidence: 'codex_summary_metadata' });
  });

  it('CONTROL: an exact review object `commit.oid === head` still qualifies, without any lifecycle evidence', () => {
    const receipt = receiptFor(pullRequest({ reviews: [codexReview(HEAD, at(25))], noTimeline: true, noHistory: true }));
    expect(receipt).toMatchObject({ qualified: true, reviewEvidence: 'review_object', reviewedSha: HEAD, findingCount: 0 });
  });

  it('the live read selects the head branch identity and the Ready events', () => {
    expect(PULL_REQUEST_REVIEW_QUERY).toContain('headRefOid headRefName headRepository{nameWithOwner}');
    expect(PULL_REQUEST_REVIEW_QUERY).toContain('timelineItems(last:20,itemTypes:[READY_FOR_REVIEW_EVENT]){nodes{... on ReadyForReviewEvent{createdAt}}}');
  });

  describe('the live reader supplies the branch moves from the activity log', () => {
    afterEach(() => vi.unstubAllGlobals());

    const stubGithub = ({ activityStatus = 200, activity }) => {
      const requests = [];
      vi.stubGlobal('fetch', async (url, init) => {
        const path = String(url).replace('https://api.github.com', '');
        requests.push({ path, query: JSON.parse(init?.body ?? '{}').query ?? null });
        const respond = (status, json) => ({ ok: status === 200, status, json: async () => json });
        if (path.includes('/activity?')) return respond(activityStatus, activity);
        return respond(200, { data: { repository: { pullRequest: {
          number: PR, headRefOid: HEAD, headRefName: 'fix/branch-name', headRepository: { nameWithOwner: REPO },
          comments: { nodes: [summary()], pageInfo: { hasPreviousPage: false } },
        } } } });
      });
      return requests;
    };
    const read = () => readPullRequest({ repository: REPO, number: PR, token: 't' });

    it('reads the review query and the head branch activity; a merge-time deletion is not a move', async () => {
      const requests = stubGithub({
        activity: [
          { activity_type: 'branch_deletion', after: '0'.repeat(40), timestamp: at(40) },
          { activity_type: 'push', after: HEAD, timestamp: at(10) },
          { activity_type: 'branch_creation', after: OLDER_HEAD, timestamp: at(1) },
        ],
      });
      const pr = await read();
      expect(requests.filter((r) => r.query !== null).every((r) => r.query === PULL_REQUEST_REVIEW_QUERY)).toBe(true);
      expect(requests.map((r) => r.path))
        .toContain(`/repos/${REPO}/activity?ref=refs%2Fheads%2Ffix%2Fbranch-name&per_page=${HEAD_REF_HISTORY_PAGE_SIZE}`);
      expect(pr.headRefHistory).toEqual({
        complete: true,
        moves: [{ after: HEAD, timestamp: at(10) }, { after: OLDER_HEAD, timestamp: at(1) }],
      });
    });

    it('a full page is incomplete history, and an unreadable log is no history', async () => {
      stubGithub({ activity: Array.from({ length: HEAD_REF_HISTORY_PAGE_SIZE }, () => ({ activity_type: 'push', after: HEAD, timestamp: at(10) })) });
      expect((await read()).headRefHistory.complete).toBe(false);
      vi.unstubAllGlobals();
      stubGithub({ activityStatus: 403, activity: { message: 'Resource not accessible' } });
      expect((await read()).headRefHistory).toBeNull();
    });
  });
});

describe('process item 6 — exact-head Code + Security review via codex-review-state:v1, any trigger, no Ready event', () => {
  const state = ({ code = {}, security = {} } = {}) => `<!-- codex-review-state:v1 ${JSON.stringify({
    code_review: { commit_sha: HEAD, has_any_findings: false, has_unresolved_findings: false, status: 'completed', ...code },
    security_review: { commit_sha: HEAD, has_any_findings: null, has_unresolved_findings: null, status: 'completed', ...security },
  })} -->`;
  const body = ({ states = [state()], trigger = 'PR opened', meta = {} } = {}) => [
    '<!-- codex-pull-request-review-summary -->',
    ...states,
    `<!-- codex-security-review:v1 ${JSON.stringify({ headSha: HEAD, status: 'completed', repository: REPO, pullRequestNumber: PR, ...meta })} -->`,
    '| Review | Status | Commit | Review trigger |',
    '| --- | --- | --- | --- |',
    codeRow({ trigger }),
    securityRow({ trigger }),
  ].join('\n');
  // No Ready event and no branch history are read on this path.
  const nonReady = (options = {}, author = bot) => pullRequest({ noTimeline: true, noHistory: true,
    comments: [{ author, body: body(options), createdAt: at(25) }] });

  it('CONTROL: both reviews completed at the exact full head qualify for ANY trigger, with no Ready event or branch history', () => {
    for (const trigger of ['PR opened', 'Manual request', 'New commits pushed', 'Draft marked ready']) {
      expect({ trigger, receipt: receiptFor(nonReady({ trigger })) }).toMatchObject({ trigger,
        receipt: { qualified: true, reviewEvidence: 'codex_summary_metadata', reviewedSha: HEAD, findingCount: 0 } });
    }
  });

  it('CASUALTY (Sam): Security is current but Code reviewed a different full SHA with the SAME displayed prefix — holds', () => {
    expect(COLLIDER.slice(0, 7)).toBe(HEAD.slice(0, 7));
    holds('code at prefix-colliding SHA', nonReady({ states: [state({ code: { commit_sha: COLLIDER } })] }));
    // The Ready path cannot rescue it: a present review-state block alone decides, even with a Ready event and history.
    holds('Ready path does not override a contradicting state block', pullRequest({
      comments: [{ author: bot, body: body({ states: [state({ code: { commit_sha: COLLIDER } })], trigger: 'Draft marked ready' }), createdAt: at(25) }],
    }));
  });

  it('explains a stale Code summary beside current Security without granting credit to a clean short-SHA footer', () => {
    const pr = nonReady({ states: [state({ code: { commit_sha: OTHER_HEAD } })] });
    pr.comments.nodes.push({ author: bot, body: `Codex Review: Didn't find any major issues.
**Reviewed commit:** \`${HEAD.slice(0, 10)}\``, createdAt: at(26) });
    expect(reviewStateDiagnostic(pr, HEAD)).toEqual({ code: 'stale-head', security: 'current-completed' });
    holds('stale metadata despite a direct comment', pr);
    const running = nonReady({ states: [state({ security: { status: 'running' } })] });
    expect(reviewStateDiagnostic(running, HEAD)).toEqual({ code: 'current-completed', security: 'running' });
    holds('running security', running);
  });

  it('does not diagnose a copied, ambiguous, malformed or incomplete summary', () => {
    for (const pr of [
      nonReady({}, human),
      nonReady({ states: [state(), state()] }),
      nonReady({ states: ['<!-- codex-review-state:v1 {bad json} -->'] }),
      { ...nonReady(), comments: { ...nonReady().comments, pageInfo: { hasPreviousPage: true } } },
    ]) {
      expect(reviewStateDiagnostic(pr, HEAD)).toBeNull();
      expect(receiptFor(pr).qualified).toBe(false);
    }
  });

  it('CASUALTY: incomplete, stale, unresolved, ambiguous or untrusted review state holds', () => {
    expect.hasAssertions();
    const cases = {
      'code running': [state({ code: { status: 'running' } })],
      'security running': [state({ security: { status: 'running' } })],
      'security at another head': [state({ security: { commit_sha: OTHER_HEAD } })],
      'code at another head': [state({ code: { commit_sha: OTHER_HEAD } })],
      'code short SHA': [state({ code: { commit_sha: HEAD.slice(0, 7) } })],
      'unresolved code findings': [state({ code: { has_unresolved_findings: true } })],
      'code findings unknown (null)': [state({ code: { has_unresolved_findings: null } })],
      'unresolved security findings': [state({ security: { has_unresolved_findings: true } })],
      'two state blocks': [state(), state()],
      'malformed state JSON': ['<!-- codex-review-state:v1 {not json} -->'],
      'missing security object': [`<!-- codex-review-state:v1 ${JSON.stringify({ code_review: { commit_sha: HEAD, has_unresolved_findings: false, status: 'completed' } })} -->`],
    };
    for (const [label, states] of Object.entries(cases)) holds(label, nonReady({ states }));
    holds('no state block and no Ready event', nonReady({ states: [] }));
    holds('security metadata names another head', nonReady({ meta: { headSha: OTHER_HEAD } }));
    holds('human-authored copy', nonReady({}, human));
  });

  it('CASUALTY (Sam): a present but malformed review-state marker never falls back to the Ready path', () => {
    expect.hasAssertions();
    const malformed = {
      'marker with no braces': '<!-- codex-review-state:v1 -->',
      'marker with no closing delimiter': `<!-- codex-review-state:v1 ${JSON.stringify({ code_review: {} })}`,
      'marker with a bare array': '<!-- codex-review-state:v1 [] -->',
      'marker outside an HTML comment': 'codex-review-state:v1',
    };
    for (const [label, marker] of Object.entries(malformed)) {
      holds(`${label}, no Ready event`, nonReady({ states: [marker] }));
      // Valid legacy Ready evidence (Ready event, branch history, Ready triggers) must not rescue it.
      holds(`${label}, valid legacy Ready evidence`, pullRequest({
        comments: [{ author: bot, body: body({ states: [marker], trigger: 'Draft marked ready' }), createdAt: at(25) }],
      }));
    }
    // CONTROL: the same legacy Ready evidence with NO marker still qualifies through the Ready path.
    expect(receiptFor(pullRequest({ comments: [{ author: bot, body: body({ states: [], trigger: 'Draft marked ready' }), createdAt: at(25) }] })))
      .toMatchObject({ qualified: true, reviewedSha: HEAD });
  });

  it('CASUALTY (Sam): Security\'s unresolved flag must be exactly null or false', () => {
    expect.hasAssertions();
    for (const value of [undefined, 0, '', 'false', 'null', {}, []]) {
      const security = value === undefined ? { has_unresolved_findings: undefined } : { has_unresolved_findings: value };
      holds(`security has_unresolved_findings=${JSON.stringify(value) ?? 'missing'}`, nonReady({ states: [state({ security })] }));
    }
    // CONTROL: exactly null and exactly false qualify.
    for (const value of [null, false]) {
      expect(receiptFor(nonReady({ states: [state({ security: { has_unresolved_findings: value } })] })))
        .toMatchObject({ qualified: true, reviewedSha: HEAD });
    }
  });

  it('ADAPTED RECEIPT (not a live non-Ready result): #2100\'s real provider summary at 770b540c qualifies with no Ready event read', () => {
    const sha = '770b540cb26aad6c80019e97393c7fd1a7a771e7';
    const real = [
      '<!-- codex-pull-request-review-summary -->',
      '<!-- codex-review-state:v1 {"code_review":{"commit_sha":"770b540cb26aad6c80019e97393c7fd1a7a771e7","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":"770b540cb26aad6c80019e97393c7fd1a7a771e7","has_any_findings":null,"has_unresolved_findings":null,"status":"completed"}} -->',
      '<!-- codex-security-review:v1 {"blockingSeverityThreshold":"P0","headSha":"770b540cb26aad6c80019e97393c7fd1a7a771e7","mergeGateEnabled":false,"pullRequestNumber":2100,"repository":"relativityE/speaksharp","status":"completed"} -->',
      '| Review | Status | Commit | Review trigger |',
      '| --- | --- | --- | --- |',
      '| 📝 **Code Review** | ✅ **Completed** <relative-time datetime="2026-12-17T09:17:29.987700Z">2026-12-17T09:17:29.987700Z</relative-time> | `770b540` | Draft marked ready |',
      '| 🔒 **Security Review** | ✅ **Completed** <relative-time datetime="2026-12-17T09:20:19.373146Z">2026-12-17T09:20:19.373146Z</relative-time> | `770b540` | Draft marked ready |',
    ].join('\n');
    const pr = (head) => ({ ...pullRequest({ head, noTimeline: true, noHistory: true }), number: 2100,
      comments: { nodes: [{ author: bot, body: real, createdAt: '2026-12-17T09:20:21Z' }], pageInfo: { hasPreviousPage: false } } });
    expect(receiptFor(pr(sha))).toMatchObject({ qualified: true, reviewEvidence: 'codex_summary_metadata', reviewedSha: sha, findingCount: 0 });
    holds('real receipt, another expected head', pr(OTHER_HEAD));
  });
});
