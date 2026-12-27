/**
 * #1430 P1, thread `3983020005` — REVALIDATE AT THE MERGE BOUNDARY, NOT AT RECEIPT CREATION.
 *
 * The defect Codex named, and the one my previous evidence did NOT test. I had observed that CI showed
 * no staleness reason and concluded the freshness mechanism worked. That inference was wrong: the
 * receipt is stamped and read moments later in the same run, so of course it reads fresh. Nothing in
 * that observation touches the actual failure, which is a thread REOPENED AFTER the check went green —
 * at which point no workflow event fires, nothing re-runs, and the green check still stands.
 *
 * So these cases drive the real pre-merge entry point end to end. `guardedMerge` recollects the pull
 * request through the injected live reader, revalidates the age of the receipt the green run produced,
 * and refuses to invoke the merge unless both hold.
 *
 * REFUSAL IS ASSERTED AS "THE EXECUTOR WAS NOT CALLED", not as a returned flag. The merge is the only
 * side effect at this boundary, so whether it happened is the only observation that cannot be satisfied
 * by a function that merely reports a refusal while merging anyway.
 */
import { describe, expect, it, vi } from 'vitest';
import { guardedMerge, readExplicitReceipt, PRE_MERGE_HOLD } from '../../scripts/pre-merge-gate.mjs';
import { collectLiveReviewReceipt } from '../../scripts/collect-review-qualification.mjs';
import { DOCUMENTATION_EVIDENCE_ADMISSION, documentationEvidenceAdmission } from '../../scripts/review-qualification.mjs';

const HEAD = 'e'.repeat(40);
/** The authorized base: `main` at the SHA the exact-head/base authorization named. */
const BASE = 'b'.repeat(40);
const REPOSITORY = 'relativityE/speaksharp';
const bot = { login: 'chatgpt-codex-connector' };

/** A pull request as the LIVE GraphQL read returns it, with `threads` decided per case. */
const livePull = (threads, over = {}) => ({
  number: 1430,
  headRefOid: HEAD,
  baseRefName: 'main',
  baseRefOid: BASE,
  baseRepository: { nameWithOwner: REPOSITORY },
  files: { nodes: [{ path: 'scripts/pre-merge-gate.mjs' }], pageInfo: { hasNextPage: false } },
  reviews: {
    nodes: [{
      author: bot, state: 'COMMENTED', commit: { oid: HEAD },
      body: 'reviewed', submittedAt: '2026-09-10T20:00:00Z',
    }],
    pageInfo: { hasPreviousPage: false },
  },
  reviewThreads: { nodes: threads, pageInfo: { hasNextPage: false } },
  ...over,
});

/**
 * #1430 fix-forward `3991388525`: a RESOLVED same-head P0/P1 now blocks unless its review was dismissed with authority (#1438 PM
 * DECISION `5639300027`). The
 * resolved threads these cases use as "live state is clean" are therefore findings made at an EARLIER head,
 * which is what a resolved blocker from a previous round really is. The same-head case has its own cases.
 */
const PRIOR_HEAD = 'a'.repeat(40);
const thread = (isResolved, body, sha = isResolved ? PRIOR_HEAD : HEAD) => ({
  isResolved,
  comments: {
    nodes: [{
      author: bot, body, createdAt: '2026-09-10T20:00:00Z',
      commit: { oid: sha }, originalCommit: { oid: sha },
      pullRequestReview: { state: 'COMMENTED', commit: { oid: sha } },
    }],
    pageInfo: { hasPreviousPage: false },
  },
});

const RELEASE_FINDING_BODY = 'P1 Badge — a live release finding';

describe('#1674 pinned documentation at the actual merge boundary', () => {
  const makeLive = () => livePull([], { number: 1674, headRepository: { nameWithOwner: REPOSITORY },
    files: { nodes: DOCUMENTATION_EVIDENCE_ADMISSION.files.map(({ path }) => ({ path })), pageInfo: { hasNextPage: false } },
    documentationEvidence: { repository: REPOSITORY, number: 1674, headRepository: REPOSITORY, baseRef: 'main',
      headSha: HEAD, baseSha: BASE, treeSha: 'c'.repeat(40), complete: true,
      entries: DOCUMENTATION_EVIDENCE_ADMISSION.files.map(row => ({ ...row, type: 'blob' })) } });
  it.each(['accepted', 'missing live metadata', 'changed content', 'extra runtime path', 'stale receipt', 'live P1', 'unenforced protection'])(
    'retains guard requirements: %s', async scenario => {
      const live = makeLive();
      if (scenario === 'missing live metadata') delete live.documentationEvidence;
      if (scenario === 'changed content') live.documentationEvidence.entries[0].oid = 'a'.repeat(40);
      if (scenario === 'extra runtime path') live.files.nodes.push({ path: 'scripts/unreviewed.mjs' });
      if (scenario === 'live P1') live.reviewThreads.nodes.push(thread(false, RELEASE_FINDING_BODY));
      const mergeExecutor = vi.fn(async () => ({ sha: 'merged' }));
      const outcome = await guardedMerge({ repository: REPOSITORY, prNumber: 1674,
        expectedHeadSha: HEAD, expectedBaseSha: BASE, token: 'synthetic',
        priorReceipt: receiptAgedMinutes(scenario === 'stale receipt' ? 90 : 1, { pullRequestNumber: 1674 }),
        readPullRequest: async () => live,
        readBaseProtection: async () => scenario === 'unenforced protection' ? 'not_enforced' : 'enforced', mergeExecutor });
      expect(outcome.mergeInvoked).toBe(scenario === 'accepted');
      expect(mergeExecutor).toHaveBeenCalledTimes(scenario === 'accepted' ? 1 : 0);
    });
});

/**
 * The receipt the earlier green run produced. Age is the variable under test, so everything else is a
 * BOUND receipt: qualified, no reasons, no findings, and addressed to this pull request and this head.
 *
 * Binding is not incidental here — Codex found the boundary validated only `generatedAt`, so a fresh
 * receipt from another PR or head passed. The dedicated cases below vary each of those fields.
 */
const receiptAgedMinutes = (minutes, over = {}) => ({
  qualified: true,
  reasons: [],
  findingCount: 0,
  pullRequestNumber: 1430,
  currentSha: HEAD,
  reviewedSha: HEAD,
  repository: REPOSITORY,
  baseSha: BASE,
  generatedAt: new Date(Date.now() - minutes * 60 * 1000).toISOString(),
  ...over,
});

const runGate = async ({
  threads, priorReceipt, expectedHeadSha = HEAD, expectedBaseSha = BASE, repository = REPOSITORY, reader, live,
  // GitHub's up-to-date enforcement as the operator's credentials read it. Enforced unless a case says otherwise.
  protection = async () => 'enforced',
  executor, specialized,
}) => {
  const mergeExecutor = executor ?? vi.fn(async () => ({ sha: 'merged' }));
  const readPullRequest = reader ?? vi.fn(async () => livePull(threads, live));
  const readBaseProtection = vi.fn(protection);
  const outcome = await guardedMerge({
    repository,
    prNumber: 1430,
    expectedHeadSha,
    expectedBaseSha,
    token: 't',
    priorReceipt,
    readPullRequest,
    readBaseProtection,
    readSpecializedQualification: specialized,
    mergeExecutor,
  });
  return { outcome, mergeExecutor, readPullRequest, readBaseProtection };
};

describe('specialized evidence at the trusted merge boundary', () => {
  it.each([null, { qualified: false }, { qualified: false, pending: true }])('refuses unavailable or non-green evidence: %j', async decision => {
    const specialized = vi.fn(async () => decision);
    const { outcome, mergeExecutor } = await runGate({ threads: [], priorReceipt: receiptAgedMinutes(1), specialized });
    expect(specialized).toHaveBeenCalledWith({ repository: REPOSITORY, prNumber: 1430, expectedHeadSha: HEAD, expectedBaseSha: BASE, token: 't' });
    expect(outcome.holds).toContain(PRE_MERGE_HOLD.SPECIALIZED_NOT_QUALIFIED);
    expect(mergeExecutor).not.toHaveBeenCalled();
  });
  it('refuses a thrown read', async () => {
    const { outcome, mergeExecutor } = await runGate({ threads: [], priorReceipt: receiptAgedMinutes(1), specialized: async () => { throw new Error('unreadable'); } });
    expect(outcome.holds).toContain(PRE_MERGE_HOLD.SPECIALIZED_NOT_QUALIFIED);
    expect(mergeExecutor).not.toHaveBeenCalled();
  });
  it('allows qualified evidence', async () => {
    const { outcome, mergeExecutor } = await runGate({ threads: [], priorReceipt: receiptAgedMinutes(1), specialized: async () => ({ qualified: true }) });
    expect(outcome.mergeInvoked).toBe(true);
    expect(mergeExecutor).toHaveBeenCalledTimes(1);
  });
});

describe('#1430 P1 — the pre-merge boundary rereads live state and revalidates the receipt', () => {
  it('CASUALTY: a thread REOPENED after the green run refuses the merge', async () => {
    /**
     * The exact defect. The receipt is perfectly fresh and says qualified — it was written before the
     * reopen and cannot know about it. Only the live re-read sees the thread, so if the boundary
     * trusted the receipt this would merge with a live P1 open.
     */
    const { outcome, mergeExecutor } = await runGate({
      threads: [thread(false, RELEASE_FINDING_BODY)],
      priorReceipt: receiptAgedMinutes(1),
    });

    expect(mergeExecutor, 'the merge must never be invoked with a live P1 open').not.toHaveBeenCalled();
    expect(outcome.mergeInvoked).toBe(false);
    expect(outcome.holds.join(' ')).toContain(PRE_MERGE_HOLD.LIVE_FINDINGS);
  });

  it('CASUALTY: a receipt past its age bound refuses the merge', async () => {
    // Live state is clean, so only the receipt's age can refuse here. A boundary that re-read threads
    // but never rechecked the age would merge on evidence that no longer describes the tree.
    const { outcome, mergeExecutor } = await runGate({
      threads: [thread(true, 'P1 Badge — addressed and resolved')],
      priorReceipt: receiptAgedMinutes(90),
    });

    expect(mergeExecutor, 'stale evidence must not merge').not.toHaveBeenCalled();
    expect(outcome.mergeInvoked).toBe(false);
    expect(outcome.holds.join(' ')).toContain(PRE_MERGE_HOLD.RECEIPT_STALE);
  });

  it('POSITIVE CONTROL: a fresh receipt plus a clean live read DOES invoke the merge', async () => {
    /**
     * Without this the two refusals above would pass against a boundary that refuses everything — which
     * is the failure mode I have hit repeatedly on this PR, so it is asserted rather than assumed.
     */
    const { outcome, mergeExecutor, readPullRequest } = await runGate({
      threads: [thread(true, 'P1 Badge — addressed and resolved')],
      priorReceipt: receiptAgedMinutes(1),
    });

    expect(readPullRequest, 'the live read really happened').toHaveBeenCalledTimes(1);
    expect(mergeExecutor, 'and the merge was invoked exactly once').toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ merged: true, mergeInvoked: true, holds: [] });
  });

  it('CASUALTY: an unreadable live thread state refuses rather than assuming it is clean', async () => {
    // An unreadable state is not an empty one. Treating a failed read as "no findings" would turn a
    // transient API failure into permission to merge.
    const { outcome, mergeExecutor } = await runGate({
      threads: [],
      priorReceipt: receiptAgedMinutes(1),
      reader: vi.fn(async () => { throw new Error('graphql exploded'); }),
    });

    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toContain(PRE_MERGE_HOLD.LIVE_READ_FAILED);
  });

  it('CASUALTY: a missing or undated receipt refuses rather than skipping the age check', async () => {
    // "No receipt" and "a receipt we cannot date" are both indistinguishable from stale.
    for (const priorReceipt of [null, { qualified: true }, { qualified: true, generatedAt: 'not-a-date' }]) {
      const { outcome, mergeExecutor } = await runGate({
        threads: [thread(true, 'P1 Badge — resolved')],
        priorReceipt,
      });
      expect(mergeExecutor).not.toHaveBeenCalled();
      expect(outcome.holds.some((h) => h.startsWith('pre_merge_receipt_'))).toBe(true);
    }
  });

  it('CASUALTY: a head that moved since authorization refuses the merge', async () => {
    // The authorization named a SHA; if the live head is a different commit, this decision is about a
    // different tree than the one that was reviewed and authorized.
    const { outcome, mergeExecutor } = await runGate({
      threads: [thread(true, 'P1 Badge — resolved')],
      priorReceipt: receiptAgedMinutes(1),
      expectedHeadSha: 'f'.repeat(40),
    });

    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toContain(PRE_MERGE_HOLD.HEAD_MOVED);
  });
});

describe('#1430 P1s `3986417422` + `3986417417` — the merge is bound to the authorized base and repository', () => {
  const ADVANCED = 'c'.repeat(40);
  const resolved = () => [thread(true, 'P1 Badge — addressed and resolved')];

  /*
   * EVERY REFUSAL BELOW IS ASSERTED WITH `toEqual([code])`, NOT `toContain`. A fixture that tripped two
   * predicates would prove neither, and a mutation deleting one of them would survive behind the other.
   * Where a malformed value is under test it is supplied CONSISTENTLY to the authorization, the receipt and
   * the live read, so the shape check is the only thing left that can refuse.
   */

  it('CASUALTY: a matching head on an ADVANCED live base refuses the merge', async () => {
    /**
     * Codex P1 `3986417422`. The receipt and the authorization agree on the base; only the live base has
     * moved. Binding the head alone let the same reviewed head squash-land on a `main` nobody reviewed, and
     * this repository has no "require branch up to date" protection that would catch it instead.
     */
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1), live: { baseRefOid: ADVANCED },
    });
    expect(mergeExecutor, 'a moved base must never merge').not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.BASE_MOVED]);
  });

  it('CASUALTY: a live read with NO base OID refuses rather than skipping the comparison', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1), live: { baseRefOid: undefined },
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.BASE_MOVED]);
  });

  it('CASUALTY: a MALFORMED authorized base SHA refuses, even when every other source repeats it', async () => {
    for (const bad of ['not-a-sha', BASE.slice(1), `${BASE}0`, 'g'.repeat(40)]) {
      const { outcome, mergeExecutor } = await runGate({
        threads: resolved(),
        expectedBaseSha: bad,
        priorReceipt: receiptAgedMinutes(1, { baseSha: bad }),
        live: { baseRefOid: bad },
      });
      expect(mergeExecutor, `base ${JSON.stringify(bad)} must not merge`).not.toHaveBeenCalled();
      expect(outcome.holds).toEqual([PRE_MERGE_HOLD.BASE_UNAUTHORIZED]);
    }
  });

  it('CASUALTY: a MISSING authorized base SHA refuses', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1), expectedBaseSha: null,
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toContain(PRE_MERGE_HOLD.BASE_UNAUTHORIZED);
  });

  it('CASUALTY: a stored receipt produced against ANOTHER base refuses', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1, { baseSha: ADVANCED }),
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.RECEIPT_WRONG_BASE]);
  });

  it('CASUALTY: a stored receipt that OMITS its base refuses — absence is not a match', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1, { baseSha: undefined }),
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.RECEIPT_WRONG_BASE]);
  });

  it('CASUALTY: a stored receipt for ANOTHER repository refuses', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1, { repository: 'someone/else' }),
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.RECEIPT_WRONG_REPOSITORY]);
  });

  it('CASUALTY: a live pull request in ANOTHER repository, or naming none, refuses', async () => {
    for (const baseRepository of [{ nameWithOwner: 'someone/else' }, undefined]) {
      const { outcome, mergeExecutor } = await runGate({
        threads: resolved(), priorReceipt: receiptAgedMinutes(1), live: { baseRepository },
      });
      expect(mergeExecutor, `live repository ${JSON.stringify(baseRepository)} must not merge`).not.toHaveBeenCalled();
      expect(outcome.holds).toEqual([PRE_MERGE_HOLD.LIVE_WRONG_REPOSITORY]);
    }
  });

  it('CASUALTY: a MALFORMED authorized repository refuses, even when every other source repeats it', async () => {
    for (const bad of ['no-slash', 'a/b/c', 'own er/name']) {
      const { outcome, mergeExecutor } = await runGate({
        threads: resolved(),
        repository: bad,
        priorReceipt: receiptAgedMinutes(1, { repository: bad }),
        live: { baseRepository: { nameWithOwner: bad } },
      });
      expect(mergeExecutor, `repository ${JSON.stringify(bad)} must not merge`).not.toHaveBeenCalled();
      expect(outcome.holds).toEqual([PRE_MERGE_HOLD.REPOSITORY_UNAUTHORIZED]);
    }
  });

  it('CASUALTY: a pull request whose base branch is NOT `main` refuses, even when its base SHA matches', async () => {
    /**
     * The authorization is for `main` at one SHA. A pull request targeting any other branch is not that
     * merge, even when that branch's tip happens to equal the authorized base SHA — which is exactly the
     * case the SHA comparison alone cannot tell apart. A missing branch name is a hold, not a skip.
     */
    for (const baseRefName of ['release', 'Main', undefined]) {
      const { outcome, mergeExecutor } = await runGate({
        threads: resolved(), priorReceipt: receiptAgedMinutes(1), live: { baseRefName },
      });
      expect(mergeExecutor, `base branch ${JSON.stringify(baseRefName)} must not merge`).not.toHaveBeenCalled();
      expect(outcome.holds).toEqual([PRE_MERGE_HOLD.BASE_NOT_MAIN]);
    }
  });

  it('POSITIVE CONTROL: the exact repository, PR, head and base DOES invoke the merge, passing all four', async () => {
    /**
     * Without this every refusal above could pass against a gate that refuses everything. The executor's
     * arguments are asserted as well, because repository propagation is the other half of `3986417417`: a
     * guard that validated one repository and merged in whichever one the checkout belongs to would still
     * count as "invoked".
     */
    const { outcome, mergeExecutor } = await runGate({ threads: resolved(), priorReceipt: receiptAgedMinutes(1) });
    expect(outcome).toMatchObject({ merged: true, mergeInvoked: true, holds: [] });
    expect(mergeExecutor).toHaveBeenCalledTimes(1);
    expect(mergeExecutor).toHaveBeenCalledWith({
      repository: REPOSITORY, number: 1430, expectedHeadSha: HEAD, expectedBaseSha: BASE,
    });
  });
});

describe('#1430 P1 `3988517243` — the merge proceeds only where GitHub itself enforces an up-to-date base', () => {
  const resolved = () => [thread(true, 'P1 Badge — addressed and resolved')];

  /*
   * No client-side merge API can pin the base SHA: `gh pr merge` and every GraphQL merge input bind the HEAD
   * only. The race between the guard's final live base read and the merge is therefore closed by GitHub's own
   * "Require branches to be up to date before merging" rule, bound to admins too, which rejects an out-of-date
   * head at merge time. This boundary's job is to REFUSE unless that enforcement is read and enabled, and to
   * report GitHub's rejection honestly when the race is lost.
   *
   * Every refusal is asserted with `toEqual([code])`, so exactly one predicate can refuse each case.
   */

  it('CASUALTY: up-to-date enforcement read as NOT enforced refuses the merge', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1), protection: async () => 'not_enforced',
    });
    expect(mergeExecutor, 'without platform enforcement the base race is open').not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.UP_TO_DATE_NOT_ENFORCED]);
  });

  it('CASUALTY: anything but the exact `enforced` verdict refuses — a truthy value is not enforcement', async () => {
    for (const verdict of [true, 'ENFORCED', undefined, null, { strict: true }]) {
      const { outcome, mergeExecutor } = await runGate({
        threads: resolved(), priorReceipt: receiptAgedMinutes(1), protection: async () => verdict,
      });
      expect(mergeExecutor, `verdict ${JSON.stringify(verdict)} must not merge`).not.toHaveBeenCalled();
      expect(outcome.holds).toEqual([PRE_MERGE_HOLD.UP_TO_DATE_NOT_ENFORCED]);
    }
  });

  it('CASUALTY: UNREADABLE enforcement refuses — unreadable is never treated as enabled', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1),
      protection: async () => { throw new Error('github_api_403'); },
    });
    expect(mergeExecutor).not.toHaveBeenCalled();
    expect(outcome.holds).toEqual([PRE_MERGE_HOLD.UP_TO_DATE_UNREADABLE]);
  });

  it('CASUALTY (race analogue): GitHub rejecting the merge after the final live read is reported, never as merged', async () => {
    /**
     * The base can still advance between the guard's last read and the merge call. With strict enforcement
     * GitHub refuses the now out-of-date head, and the executor surfaces that as a failure. The rejection must be
     * reported by name; it must neither escape as an unhandled error nor read as a merge.
     */
    const { outcome, mergeExecutor } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1),
      executor: vi.fn(async () => { throw new Error('gh_pr_merge_failed_status_1'); }),
    });
    expect(mergeExecutor, 'the merge was attempted').toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ merged: false, mergeInvoked: true, holds: [PRE_MERGE_HOLD.MERGE_REJECTED] });
  });

  it('POSITIVE CONTROL: enforced up-to-date protection and the exact tuple DOES merge, after reading enforcement for this repository', async () => {
    const { outcome, mergeExecutor, readBaseProtection } = await runGate({
      threads: resolved(), priorReceipt: receiptAgedMinutes(1),
    });
    expect(readBaseProtection, 'enforcement was read for the authorized repository').toHaveBeenCalledWith({
      repository: REPOSITORY, token: 't',
    });
    expect(mergeExecutor).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ merged: true, mergeInvoked: true, holds: [] });
  });
});


const FINANCE_PINS = [
  {
    "path": "local-packets/1599-model-status-control/README.md",
    "oid": "82b446d7b17f64e243d1245ddf5967289dd42154",
    "mode": "100644",
    "size": 2927
  },
  {
    "path": "local-packets/1599-model-status-control/edit.mjs",
    "oid": "9942d9759b6ed2e09183fea1dff432212f1bb523",
    "mode": "100644",
    "size": 1459
  },
  {
    "path": "local-packets/1599-model-status-control/inspect-native.py",
    "oid": "e02ed0ca701232bdfa37eacbdebcd1f93b409363",
    "mode": "100644",
    "size": 723
  },
  {
    "path": "local-packets/1599-model-status-control/native-receipts.json",
    "oid": "058fbb2cb968b85d0cf66aee9aff08977064dc93",
    "mode": "100644",
    "size": 3906
  },
  {
    "path": "local-packets/1599-model-status-control/preserve-package.py",
    "oid": "ac271ead1d1c58d30a069a4b437cd6893eaf7acf",
    "mode": "100644",
    "size": 2442
  },
  {
    "path": "local-packets/1599-model-status-control/verify-native-source.txt",
    "oid": "aba182a343f8e4377f15577c2347a3c9520149bf",
    "mode": "100644",
    "size": 6526
  },
  {
    "path": "product_release/ROADMAP.md",
    "oid": "1769c07635ead0df59990bcdb6fb949e182e0838",
    "mode": "100644",
    "size": 23129
  },
  {
    "path": "product_release/work_items/financial-analysis/FINANCIAL_MODEL_REVIEW_2026-10-12.md",
    "oid": "5c5153087db6619e24b848b46b9c879e9bee932d",
    "mode": "100644",
    "size": 21193
  },
  {
    "path": "product_release/work_items/financial-analysis/SpeakSharp_Updated_Financial_Model_2026-10-12.xlsx",
    "oid": "c78f60fa0383ae2461f209bdb96a0a50b2909f5e",
    "mode": "100644",
    "size": 76656
  }
];
describe('#1599 pinned documentation at the actual merge boundary', () => {
  const makeLive = () => livePull([], { number: 1599, headRepository: { nameWithOwner: REPOSITORY },
    files: { nodes: FINANCE_PINS.map(({ path }) => ({ path })), pageInfo: { hasNextPage: false } },
    documentationEvidence: { repository: REPOSITORY, number: 1599, headRepository: REPOSITORY, baseRef: 'main',
      headSha: HEAD, baseSha: BASE, treeSha: 'c'.repeat(40), complete: true,
      entries: FINANCE_PINS.map(row => ({ ...row, type: 'blob' })) } });
  it.each(['accepted', 'missing live metadata', 'changed content', 'extra runtime path', 'stale receipt', 'live P1', 'unenforced protection'])(
    'retains guard requirements: %s', async scenario => {
      const live = makeLive();
      if (scenario === 'missing live metadata') delete live.documentationEvidence;
      if (scenario === 'changed content') live.documentationEvidence.entries[0].oid = 'a'.repeat(40);
      if (scenario === 'extra runtime path') live.files.nodes.push({ path: 'scripts/unreviewed.mjs' });
      if (scenario === 'live P1') live.reviewThreads.nodes.push(thread(false, RELEASE_FINDING_BODY));
      const mergeExecutor = vi.fn(async () => ({ sha: 'merged' }));
      const outcome = await guardedMerge({ repository: REPOSITORY, prNumber: 1599,
        expectedHeadSha: HEAD, expectedBaseSha: BASE, token: 'synthetic',
        priorReceipt: receiptAgedMinutes(scenario === 'stale receipt' ? 90 : 1, { pullRequestNumber: 1599 }),
        readPullRequest: async () => live,
        readBaseProtection: async () => scenario === 'unenforced protection' ? 'not_enforced' : 'enforced', mergeExecutor });
      expect(outcome.mergeInvoked).toBe(scenario === 'accepted');
      expect(mergeExecutor).toHaveBeenCalledTimes(scenario === 'accepted' ? 1 : 0);
    });
});


describe('#1430 fix-forward `3991388525` — a resolved same-head blocker does not merge without an authorized dismissal', () => {
  const sameHeadResolved = (reviewState = 'COMMENTED') => {
    const t = thread(true, 'P1 Badge — resolved without re-review', HEAD);
    t.comments.nodes[0].pullRequestReview.state = reviewState;
    return [t];
  };

  it('CASUALTY: resolved at the authorized head and never dismissed — the executor is not called', async () => {
    const { outcome, mergeExecutor } = await runGate({ threads: sameHeadResolved(), priorReceipt: receiptAgedMinutes(1) });
    expect(mergeExecutor).not.toHaveBeenCalled();
    // The finding is counted AND the live receipt's own verdict refuses, for the same single reason.
    expect(outcome.holds).toEqual([
      `${PRE_MERGE_HOLD.LIVE_FINDINGS}:1`,
      `${PRE_MERGE_HOLD.LIVE_NOT_QUALIFIED}:open_findings:1`,
    ]);
  });

  it('CONTROL: the same finding inside an authorized DISMISSED review merges (#1438 PM DECISION `5639300027`)', async () => {
    const { outcome, mergeExecutor } = await runGate({
      threads: sameHeadResolved('DISMISSED'), priorReceipt: receiptAgedMinutes(1),
    });
    expect(mergeExecutor).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ merged: true, mergeInvoked: true, holds: [] });
  });
});

describe('default API merge receipt', () => {
  const apiPull = (threads, over = {}) => livePull(threads, { state:'OPEN',
    comments:{nodes:[],pageInfo:{hasPreviousPage:false}}, ...over });
  async function run({ first, last, explicit, collectorAge, protection, now } = {}) {
    const clean = apiPull([]);
    const read = vi.fn()
      .mockImplementationOnce(first ?? (async () => clean))
      .mockImplementationOnce(last ?? (async () => clean));
    const readEnforcement = vi.fn(async () => true);
    const collector = vi.fn(async args => {
      const value = await collectLiveReviewReceipt({ ...args, readPull: read, readEnforcement });
      if (collectorAge !== undefined) value.generatedAt = receiptAgedMinutes(collectorAge).generatedAt;
      return value;
    });
    const mergeExecutor = vi.fn(async () => ({ sha: 'merged' }));
    const result = await guardedMerge({
      repository: REPOSITORY, prNumber: 1430, expectedHeadSha: HEAD, expectedBaseSha: BASE, token: 'synthetic',
      priorReceipt: explicit, collectDefaultReceipt: collector, readPullRequest: read,
      readBaseProtection: protection ?? (async () => 'enforced'), mergeExecutor, now,
    });
    return { result, read, collector, mergeExecutor, readEnforcement };
  }

  it('collects from API by default, then confirms current state and strict protection before the executor', async () => {
    const { result, read, collector, mergeExecutor, readEnforcement } = await run();
    expect(result.merged).toBe(true);
    expect(collector).toHaveBeenCalledExactlyOnceWith({
      repository: REPOSITORY, number: 1430, token: 'synthetic', expectedHeadSha: HEAD, expectedBaseSha: BASE,
    });
    expect(readEnforcement).toHaveBeenCalledExactlyOnceWith({ repository: REPOSITORY, branch: 'main', token: 'synthetic' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(mergeExecutor).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['collector down', { first: async () => { throw Error('unavailable'); } }, PRE_MERGE_HOLD.RECEIPT_API_UNAVAILABLE],
    ['moved first receipt base', { first: async () => apiPull([], {state:'OPEN', baseRefOid:PRIOR_HEAD}) }, PRE_MERGE_HOLD.RECEIPT_API_UNAVAILABLE],
    ['reopened thread after collection', { last: async () => apiPull([thread(false, RELEASE_FINDING_BODY)], {state:'OPEN'}) }, PRE_MERGE_HOLD.LIVE_FINDINGS],
    ['head moved after collection', { last: async () => apiPull([], {state:'OPEN', headRefOid:PRIOR_HEAD}) }, PRE_MERGE_HOLD.HEAD_MOVED],
    ['base moved after collection', { last: async () => apiPull([], {state:'OPEN', baseRefOid:PRIOR_HEAD}) }, PRE_MERGE_HOLD.BASE_MOVED],
    ['closed after collection', { last: async () => apiPull([], {state:'CLOSED'}) }, PRE_MERGE_HOLD.LIVE_NOT_QUALIFIED],
    ['missing review threads in final API read', { last: async () => apiPull([], {reviewThreads:null}) }, PRE_MERGE_HOLD.LIVE_READ_FAILED],
    ['null final API read', { last: async () => null }, PRE_MERGE_HOLD.LIVE_READ_FAILED],
    ['final read failed', { last: async () => { throw Error('unavailable'); } }, PRE_MERGE_HOLD.LIVE_READ_FAILED],
    ['stale collector receipt', { collectorAge:61 }, PRE_MERGE_HOLD.RECEIPT_STALE],
    ['strict is off', { protection:async ()=>'not_enforced' }, PRE_MERGE_HOLD.UP_TO_DATE_NOT_ENFORCED],
  ])('does not invoke the merge if %s', async (_, args, reason) => {
    const { result, mergeExecutor } = await run(args);
    expect(result.holds.some(value => value.startsWith(reason))).toBe(true);
    expect(mergeExecutor).not.toHaveBeenCalled();
  });

  it('accepts an explicit 59-minute receipt without collecting; an expired or missing explicit file never falls back', async () => {
    const good = await run({ explicit: receiptAgedMinutes(59) });
    expect(good.result.merged).toBe(true);
    expect(good.collector).not.toHaveBeenCalled();
    for (const explicit of [receiptAgedMinutes(61), readExplicitReceipt(''), readExplicitReceipt('/missing-explicit-review-receipt')]) {
      const value = await run({ explicit });
      expect(value.result.merged).toBe(false);
      expect(value.collector).not.toHaveBeenCalled();
      expect(value.mergeExecutor).not.toHaveBeenCalled();
    }
    expect(readExplicitReceipt(undefined)).toBeUndefined();
  });

  it('rechecks freshness immediately before executing after a slow API/protection read', async () => {
    vi.useFakeTimers();
    try {
      const result = await run({ explicit: receiptAgedMinutes(59), protection: async () => {
        vi.setSystemTime(Date.now() + 2 * 60_000);
        return 'enforced';
      } });
      expect(result.result.holds.join(' ')).toContain(PRE_MERGE_HOLD.RECEIPT_STALE);
      expect(result.mergeExecutor).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
});

describe('#2141 independently verified integration identity at protected merge', () => {
  const pins = documentationEvidenceAdmission(REPOSITORY, 2141).files;
  const makeLive = () => livePull([], { state: 'OPEN', number: 2141, headRepository: { nameWithOwner: REPOSITORY },
    timelineItems: { nodes: [{ createdAt: '2026-09-10T19:00:00Z' }] },
    headRefHistory: { complete: true, moves: [{ after: HEAD, timestamp: '2026-09-10T18:59:00Z' }] },
    comments: { nodes: [{ author: bot, body: [
      '<!-- codex-pull-request-review-summary -->',
      '<!-- codex-security-review:v1 ' + JSON.stringify({ headSha: HEAD, status: 'completed' }) + ' -->',
      '| 📝 **Code Review** | ✅ **Completed** <relative-time datetime="2026-09-10T20:00:00Z">completed</relative-time> | `eeeeeee` | Draft marked ready |',
      '| 🔒 **Security Review** | ✅ **Completed** <relative-time datetime="2026-09-10T20:00:00Z">completed</relative-time> | `eeeeeee` | Draft marked ready |',
    ].join('\n') }], pageInfo: { hasPreviousPage: false } },
    files: { nodes: pins.map(({ path }) => ({ path, changeType: 'MODIFIED' })), pageInfo: { hasNextPage: false } },
    documentationEvidence: { repository: REPOSITORY, number: 2141, headRepository: REPOSITORY, baseRef: 'main',
      headSha: HEAD, baseSha: BASE, treeSha: 'c'.repeat(40), mergeSha: 'd'.repeat(40), runId: 1, attempt: 1,
      complete: true, entries: pins.map(row => ({ ...row, type: 'blob', changeType: 'MODIFIED' })) } });
  it.each(['unchanged qualifying scope', 'reopened review', 'missing review', 'base drift', 'changed run', 'missing proof'])(
    'rechecks the exact proof after protection read: %s', async scenario => {
      const latest = makeLive();
      if (scenario === 'reopened review') latest.reviewThreads.nodes.push(thread(false, RELEASE_FINDING_BODY));
      if (scenario === 'missing review') latest.comments.nodes[0].body = latest.comments.nodes[0].body.split('\n')
        .filter(line => !line.includes('Security Review')).join('\n');
      if (scenario === 'base drift') latest.documentationEvidence.baseSha = 'a'.repeat(40);
      if (scenario === 'changed run') latest.documentationEvidence.runId = 2;
      if (scenario === 'missing proof') latest.documentationEvidence = null;
      const mergeExecutor = vi.fn();
      const readPullRequest = vi.fn().mockResolvedValueOnce(makeLive()).mockResolvedValueOnce(latest);
      const result = await guardedMerge({ repository: REPOSITORY, prNumber: 2141, expectedHeadSha: HEAD,
        expectedBaseSha: BASE, token: 'synthetic', priorReceipt: receiptAgedMinutes(1, { pullRequestNumber: 2141 }),
        readPullRequest, readBaseProtection: async () => 'enforced', mergeExecutor });
      expect(readPullRequest).toHaveBeenCalledTimes(2);
      expect(result.mergeInvoked).toBe(scenario === 'unchanged qualifying scope');
      expect(mergeExecutor).toHaveBeenCalledTimes(scenario === 'unchanged qualifying scope' ? 1 : 0);
    });
});
