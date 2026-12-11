import { describe, expect, it } from 'vitest';
import * as scope from '../../scripts/lib/namedDocumentationMergeScope.mjs';
import { documentationEvidenceAdmission } from '../../scripts/review-qualification.mjs';
import { buildReviewReceipt, collectLiveReviewReceipt } from '../../scripts/collect-review-qualification.mjs';

const repository = 'relativityE/speaksharp', number = 2141, prefix = `/repos/${repository}`;
const base = 'abe49f38f1316ab858052ce4b495cb2ccd133d17';
const head = '88aaae8de664178961d78fc739a16dcac01c15e4';
const push = '3965a85a5e7c920bfe2e3af6fac0512a0e02b3f9';
const originalMerge = 'f45738882a0f362644b2ef2d8f9e2c696deff34f';
const tree = 'c849c9eca563a5a0752cd342aa4ff86de36e47cd';
const oldTree = 'a'.repeat(40), stale = 'e569ddbe0ec253abd5049f54c2ff1ae6e14c02ba';
const { files } = documentationEvidenceAdmission(repository, number);
const oldRunId = 48449639651, pushRunId = 48462014640;
const mergedAt = '2026-12-10T03:08:22Z', oldFinished = '2026-12-10T02:02:00Z';
const pull = { number, state: 'closed', merged: true, merged_at: mergedAt, merge_commit_sha: push,
  head: { sha: head, repo: { full_name: repository } },
  base: { sha: stale, ref: 'main', repo: { full_name: repository } }, changed_files: 22 };
const currentPush = { id: pushRunId, attempt: 1, sha: push };
const row = ({ path, oid, mode, size }) => ({ path, sha: oid, mode, size, type: 'blob' });
const old = files.map(f => ({ ...row(f), sha: 'b'.repeat(40) }));
const next = files.map(row);
const success = ['full-evidence', 'report', 'exact-head-review-qualification', 'merge-qualification'];

function provider(path) {
  if (path.endsWith('/pulls/2141')) return pull;
  if (path.endsWith(`/git/commits/${base}`)) return { sha: base, tree: { sha: oldTree } };
  if (path.endsWith(`/git/commits/${head}`)) return { sha: head, tree: { sha: tree }, parents: [{ sha: base }] };
  if (path.endsWith(`/git/commits/${push}`)) return { sha: push, tree: { sha: tree }, parents: [{ sha: base }] };
  if (path.endsWith(`/git/commits/${originalMerge}`)) return { sha: originalMerge, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] };
  if (path.endsWith(`/git/trees/${oldTree}?recursive=1`)) return { sha: oldTree, tree: old, truncated: false };
  if (path.endsWith(`/git/trees/${tree}?recursive=1`)) return { sha: tree, tree: next, truncated: false };
  const match = /\/actions\/runs\/(\d+)/.exec(path);
  const id = match ? Number(match[1]) : oldRunId;
  const isPush = id === pushRunId, sha = isPush ? push : head;
  const run = { id, path: '.github/workflows/ci.yml', event: isPush ? 'push' : 'pull_request',
    head_branch: isPush ? 'main' : 'docs', head_sha: sha, run_attempt: 1,
    status: isPush ? 'in_progress' : 'completed', conclusion: isPush ? null : 'success',
    repository: { full_name: repository }, head_repository: { full_name: repository },
    run_started_at: isPush ? '2026-12-10T03:08:30Z' : '2026-12-10T01:38:00Z', updated_at: isPush ? '2026-12-10T03:20:00Z' : oldFinished,
    pull_requests: [] };
  if (path.includes('/workflows/')) return { total_count: 1, workflow_runs: [run] };
  if (path.includes('/jobs?')) {
    const jobs = (isPush ? ['full-evidence'] : success).map(name => ({
      name, run_id: id, head_sha: sha, status: 'completed', conclusion: 'success',
      started_at: '2026-12-10T02:00:00Z', completed_at: '2026-12-10T02:01:30Z',
    }));
    return { total_count: jobs.length, jobs };
  }
  if (path.includes('/artifacts?name=review-qualification-')) return { total_count: 1, artifacts: [{
    id: 33, name: `review-qualification-${head}`, expired: false, digest: `sha256:${'e'.repeat(64)}`,
    created_at: '2026-12-10T02:01:10Z', workflow_run: { id: oldRunId, head_sha: head },
  }] };
  if (path.includes('/artifacts?')) return { total_count: 1, artifacts: [{
    id: isPush ? 31 : 32, name: 'ci-metrics', expired: false, digest: `sha256:${'b'.repeat(64)}`,
    created_at: isPush ? '2026-12-10T03:20:00Z' : '2026-12-10T02:01:00Z', workflow_run: { id, head_sha: sha },
  }] };
  return run;
}
function download({ artifactId }) {
  const pushArtifact = artifactId === 31;
  const originatingCi = { runId: String(pushArtifact ? pushRunId : oldRunId), runAttempt: '1', commit: pushArtifact ? push : originalMerge };
  return { schemaVersion: 1, originatingCi, qualityProvenance: { source: 'github-actions', tree, ...originatingCi } };
}
const originalReceipt = { qualified: true, repository, pullRequestNumber: number, baseSha: base, currentSha: head,
  reviewedSha: head, reviewScope: 'pinned_product_release_documentation_evidence', reviewStatus: 'completed',
  reviewEvidence: 'codex_summary_metadata', findingCount: 0, reasons: [], generatedAt: '2026-12-10T02:01:00Z',
  reviewSubmittedAt: '2026-12-10T01:59:00Z' };
const proof = (input = {}) => scope.proveNamedDocumentationMergedPush({
  repository, number, head, files, currentPush, read: provider, download, downloadReview: () => originalReceipt, ...input,
});

describe('named #2141 post-merge push evidence', () => {
  it('proves the actual 15 pins despite 22 stale rows and an empty original run association', async () => {
    const result = await proof();
    expect(result).toMatchObject({ baseSha: base, headSha: head, mergeSha: push, treeSha: tree });
    expect(result.entries).toEqual(files.map(file => ({ ...file, type: 'blob', changeType: 'MODIFIED' })));
  });

  it.each([
    ['different repository', '/pulls/', v => ({ ...v, head: { ...v.head, repo: { full_name: 'other/project' } } })],
    ['not merged', '/pulls/', v => ({ ...v, merged: false })],
    ['other target branch', '/pulls/', v => ({ ...v, base: { ...v.base, ref: 'other' } })],
    ['wrong provider merge', '/pulls/', v => ({ ...v, merge_commit_sha: base })],
    ['wrong ordered original parents', originalMerge, v => ({ ...v, parents: [...v.parents].reverse() })],
    ['push with multiple parents', `/git/commits/${push}`, v => ({ ...v, parents: [...v.parents, { sha: head }] })],
    ['unmatched reviewed tree', `/git/commits/${head}`, v => ({ ...v, tree: { sha: oldTree } })],
    ['unmatched push tree', `/git/commits/${push}`, v => ({ ...v, tree: { sha: oldTree } })],
    ['wrong prior base', `/git/commits/${originalMerge}`, v => ({ ...v, parents: [{ sha: stale }, { sha: head }] })],
    ['truncated tree', tree, v => ({ ...v, truncated: true })],
    ['extra file', tree, v => ({ ...v, tree: [...v.tree, { ...v.tree[0], path: 'extra.md' }] })],
    ['wrong file bytes', tree, v => ({ ...v, tree: [{ ...v.tree[0], sha: 'c'.repeat(40) }, ...v.tree.slice(1)] })],
    ['wrong file mode', tree, v => ({ ...v, tree: [{ ...v.tree[0], mode: '100755' }, ...v.tree.slice(1)] })],
    ['wrong push event', `/actions/runs/${pushRunId}`, v => v.event ? { ...v, event: 'workflow_dispatch' } : v],
    ['wrong push branch', `/actions/runs/${pushRunId}`, v => v.event ? { ...v, head_branch: 'side' } : v],
    ['missing push artifact', `/actions/runs/${pushRunId}/artifacts?`, () => ({ total_count: 0, artifacts: [] })],
    ['original after merge', `/actions/runs/${oldRunId}`, v => v.event ? { ...v, updated_at: '2026-12-10T03:09:00Z' } : v],
    ['contradictory original PR association', `/actions/runs/${oldRunId}`, v => v.event ? {
      ...v, pull_requests: [{ number: 999, head: { sha: head }, base: { ref: 'main' } }],
    } : v],
    ['missing original qualification archive', '/artifacts?name=review-qualification-', () => ({ total_count: 0, artifacts: [] })],
    ['original qualification archive from outside the verified job window', '/artifacts?name=review-qualification-', v => ({
      ...v, artifacts: [{ ...v.artifacts[0], created_at: '2026-12-10T01:59:00Z' }],
    })],
  ])('denies %s', async (_reason, key, change) => {
    await expect(proof({ read: path => path.includes(key) ? change(structuredClone(provider(path))) : provider(path) })).resolves.toBeNull();
  });

  it.each([
    { pullRequestNumber: 999 }, { currentSha: base }, { reviewedSha: base }, { baseSha: stale },
    { qualified: false }, { reviewEvidence: 'identical_patch' }, { findingCount: 1 },
    { generatedAt: '2026-12-10T01:59:00Z' },
  ])('denies an unrelated or stale original qualified receipt: %s', async mutation => {
    await expect(proof({ downloadReview: () => ({ ...originalReceipt, ...mutation }) })).resolves.toBeNull();
  });

  it('does not read a different PR or an absent exact push', async () => {
    const read = () => { throw new Error('should not contact provider'); };
    await expect(proof({ number: 2142, read })).resolves.toBeNull();
    await expect(proof({ currentPush: undefined, read })).resolves.toBeNull();
  });

  it('denies provider identity movement during proof', async () => {
    let reads = 0;
    await expect(proof({ read: path => path === `${prefix}/pulls/2141` && ++reads === 2
      ? { ...pull, head: { ...pull.head, sha: base } } : provider(path) })).resolves.toBeNull();
  });
});

describe('merged-push scope does not substitute for exact review or authorize an opener', () => {
  async function reviewedSource(comment) {
    const documentationEvidence = await proof();
    return { number, state: 'MERGED', baseRefOid: base, headRefOid: head,
      baseRepository: { nameWithOwner: repository }, documentationEvidence,
      files: { nodes: documentationEvidence.entries, pageInfo: { hasNextPage: false } },
      comments: { nodes: comment ? [comment] : [], pageInfo: { hasPreviousPage: false } },
      reviews: { nodes: [], pageInfo: { hasPreviousPage: false } },
      reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
      timelineItems: { nodes: [{ createdAt: '2026-12-10T01:39:00Z' }] },
      headRefHistory: { complete: true, moves: [{ after: head, timestamp: '2026-12-10T01:37:00Z' }] },
    };
  }
  function summary(secondReview = '2026-12-10T02:00:00Z') {
    const codeTime = '2026-12-10T01:59:00Z';
    const marker = JSON.stringify({ headSha: head, repository, pullRequestNumber: number, status: 'completed' });
    const sha = '`' + head.slice(0, 7) + '`';
    return { id: 'exact-both-completed', author: { login: 'chatgpt-codex-connector' }, createdAt: codeTime,
      body: ['<!-- codex-pull-request-review-summary -->', '<!-- codex-security-review:v1 ' + marker + ' -->',
        '| 📝 **Code Review** | ✅ **Completed** <relative-time datetime="' + codeTime + '">time</relative-time> | ' + sha + ' | Draft marked ready |',
        '| 🔒 **Security Review** | ✅ **Completed** <relative-time datetime="' + secondReview + '">time</relative-time> | ' + sha + ' | Draft marked ready |'].join(String.fromCharCode(10)) };
  }

  it('holds if an exact pinned MERGED source has no exact automatic reviews', async () => {
    const result = buildReviewReceipt({ pullRequest: await reviewedSource(), expectedHeadSha: head });
    expect(result.reviewScope).toBe('pinned_product_release_documentation_evidence');
    expect(result.qualified).toBe(false);
    expect(result.reasons).toContain('named_documentation_automatic_reviews_unverified');
  });

  it('requires both exact automatic reviews before the squash timestamp', async () => {
    const receipt = buildReviewReceipt({ pullRequest: await reviewedSource(summary()), expectedHeadSha: head });
    expect(receipt.qualified).toBe(true);
    const later = await reviewedSource(summary('2026-12-10T03:09:00Z'));
    expect(buildReviewReceipt({ pullRequest: later, expectedHeadSha: head }).reasons)
      .toContain('named_documentation_automatic_reviews_unverified');
  });

  it('still denies an open exact-head finding even with both automatic completion rows', async () => {
    const pullRequest = await reviewedSource(summary());
    pullRequest.reviewThreads.nodes.push({ isResolved: false, comments: { pageInfo: { hasPreviousPage: false },
      nodes: [{ author: { login: 'chatgpt-codex-connector' }, commit: { oid: head }, body: 'P1 Badge' }] } });
    expect(buildReviewReceipt({ pullRequest, expectedHeadSha: head }).reasons).toContain('open_findings:1');
  });

  it('never passes the merged push context to an exact-base protected merge caller', async () => {
    let readArgs;
    await expect(collectLiveReviewReceipt({
      repository, number, expectedHeadSha: head, expectedBaseSha: base, currentPush,
      readPull: args => { readArgs = args; return { state: 'MERGED' }; },
    })).rejects.toThrow('Requested live PR identity unavailable');
    expect(readArgs).not.toHaveProperty('currentPush');
  });
});
