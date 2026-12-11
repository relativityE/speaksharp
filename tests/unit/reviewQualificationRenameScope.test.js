import { describe, expect, it, vi } from 'vitest';
import { collectRenamedPaths, reviewScopePaths } from '../../scripts/collect-review-qualification.mjs';
import { evaluateReviewQualification } from '../../scripts/review-qualification.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const oldPath = '.github/workflows/issue-report-url-audit.yml';
const newPath = 'product_release/archive/workflows/issue-report-url-audit.yml';
const nodes = [{ path: newPath, changeType: 'RENAMED' }];
const currentFiles = { nodes, pageInfo: { hasNextPage: false } };
const snapshot = {
  base_commit: { sha: base }, commits: [{ sha: head }],
  files: [{ filename: newPath, previous_filename: oldPath, status: 'renamed' }],
};
const classify = changedFiles => evaluateReviewQualification({
  currentSha: head, reviewedSha: head, reviewStatus: 'completed', findingCount: 0,
  changedFiles, generatedAt: new Date().toISOString(),
});

describe('exact-SHA rename paths in protected review scope', () => {
  it('requires the pinned comparison, then counts both endpoints without changing the PR file list', async () => {
    expect(classify([newPath]).reasons).toContain('no_substantive_implementation');
    const request = vi.fn(async () => snapshot);
    const files = await collectRenamedPaths(currentFiles, base, head, request);
    expect(request).toHaveBeenCalledWith(base, head);
    expect(files.nodes.map(item => item.path)).toEqual([newPath]);
    expect(reviewScopePaths(files)).toEqual([newPath, oldPath]);
    expect(classify(reviewScopePaths(files)).qualified).toBe(true);
  });

  it('does not qualify an old or blocked review after successfully recovering both paths', async () => {
    const files = await collectRenamedPaths(currentFiles, base, head, async () => snapshot);
    for (const overrides of [{ reviewedSha: base }, { reviewStatus: 'changes_requested' }, { findingCount: 1 }]) {
      const result = evaluateReviewQualification({
        currentSha: head, reviewedSha: head, reviewStatus: 'completed', findingCount: 0,
        changedFiles: reviewScopePaths(files), generatedAt: new Date().toISOString(), ...overrides,
      });
      expect(result.qualified).toBe(false);
    }
  });

  it.each([
    ['missing source', { ...snapshot, files: [{ filename: newPath, status: 'renamed' }] }],
    ['wrong base', { ...snapshot, base_commit: { sha: 'c'.repeat(40) } }],
    ['wrong head', { ...snapshot, commits: [{ sha: 'c'.repeat(40) }] }],
    ['incomplete comparison', { ...snapshot, files: [] }],
    ['another target', { ...snapshot, files: [{ ...snapshot.files[0], filename: 'other.yml' }] }],
    ['duplicate target', { ...snapshot, files: [snapshot.files[0], snapshot.files[0]] }],
    ['changed kind', { ...snapshot, files: [{ ...snapshot.files[0], status: 'added' }] }],
  ])('fails closed for %s without importing any source path', async (_name, compare) => {
    const files = await collectRenamedPaths(currentFiles, base, head, async () => compare);
    expect(files.pageInfo.hasNextPage).toBe(true);
    expect(reviewScopePaths(files)).toEqual([newPath]);
  });

  it('preserves the original non-rename path without making a second evidence request', async () => {
    const original = { ...currentFiles, nodes: [{ path: 'docs/example.md', changeType: 'MODIFIED', previousPath: oldPath }] };
    const request = vi.fn();
    const files = await collectRenamedPaths(original, base, head, request);
    expect(request).not.toHaveBeenCalled();
    expect(reviewScopePaths(files)).toEqual(['docs/example.md']);
  });

  it('never augments an incomplete PR file listing, even with a plausible compare', async () => {
    const incomplete = { ...currentFiles, pageInfo: { hasNextPage: true } };
    const request = vi.fn(async () => snapshot);
    expect(await collectRenamedPaths(incomplete, base, head, request)).toEqual(incomplete);
    expect(request).not.toHaveBeenCalled();
  });
});
