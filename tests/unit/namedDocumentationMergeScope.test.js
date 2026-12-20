import { describe, expect, it } from 'vitest';
import { proveNamedDocumentationMergeScope, readNamedDocumentationCiCheckout } from '../../scripts/lib/namedDocumentationMergeScope.mjs';
import { documentationEvidenceAdmission } from '../../scripts/review-qualification.mjs';

const repository = 'relativityE/speaksharp', number = 2141, repo = `/repos/${repository}`;
const base = '56ae68424c7ccbacf868eafbe03b2dde4678046e', head = '512360934b988ee028728711d90231fed62d93e1';
const merge = '2cf1aeea813d47fdfb8d7effaa072dbb85b8037a', tree = '406d4c0db5177519fe8d25c70c92a13c8f93b097';
const oldTree = 'a'.repeat(40), stale = 'e569ddbe'.padEnd(40, '0');
const { files } = documentationEvidenceAdmission(repository, number);
const pull = { number, state: 'open', merge_commit_sha: merge, changed_files: 18,
  head: { sha: head, repo: { full_name: repository } },
  base: { sha: stale, ref: 'main', repo: { full_name: repository } } };
const ref = { ref: 'refs/heads/main', object: { type: 'commit', sha: base } };
const rows = files.map(({ path, oid, size, mode }) => ({ path, sha: oid, size, mode, type: 'blob' }));
const expectedRead = path => ({
  [`${repo}/git/ref/heads/main`]: ref, [`${repo}/pulls/2141`]: pull,
  [`${repo}/git/commits/${merge}`]: { sha: merge, tree: { sha: tree }, parents: [{ sha: base }, { sha: head }] },
  [`${repo}/git/commits/${head}`]: { sha: head, tree: { sha: tree } },
  [`${repo}/git/commits/${base}`]: { sha: base, tree: { sha: oldTree } },
  [`${repo}/git/trees/${oldTree}?recursive=1`]: { sha: oldTree, truncated: false, tree: rows.map(entry => ({ ...entry, sha: 'b'.repeat(40) })) },
  [`${repo}/git/trees/${tree}?recursive=1`]: { sha: tree, truncated: false, tree: rows },
}[path]);
const proof = read => proveNamedDocumentationMergeScope({ repository, number, head, merge, files, read });
const change = (fragment, mutation) => path => {
  const value = structuredClone(expectedRead(path));
  return path.includes(fragment) ? mutation(value) : value;
};
describe('exact #2141 scope with stale GitHub PR base', () => {
  it('proves the existing 15 modified blobs even when the PR reports stale base and 18 files', async () => {
    const result = await proof(expectedRead);
    expect(result).toMatchObject({ baseSha: base, headSha: head, mergeSha: merge, treeSha: tree });
    expect(result.entries).toEqual(files.map(file => ({ ...file, type: 'blob', changeType: 'MODIFIED' })));
  });
  it.each([
    ['wrong ordered parents', merge, value => ({ ...value, parents: [...value.parents].reverse() })],
    ['wrong tested tree', merge, value => ({ ...value, tree: { sha: oldTree } })],
    ['wrong current PR head', '/pulls/', value => ({ ...value, head: { ...value.head, sha: base } })],
    ['truncated tree', tree, value => ({ ...value, truncated: true })],
    ['ambiguous path', tree, value => ({ ...value, tree: [...value.tree, value.tree[0]] })],
    ['renamed path', tree, value => ({ ...value, tree: [{ ...value.tree[0], path: 'renamed.md' }, ...value.tree.slice(1)] })],
    ['extra path', tree, value => ({ ...value, tree: [...value.tree, { ...value.tree[0], path: 'extra.md' }] })],
    ['changed mode', tree, value => ({ ...value, tree: [{ ...value.tree[0], mode: '100755' }, ...value.tree.slice(1)] })],
    ['changed pinned size', tree, value => ({ ...value, tree: [{ ...value.tree[0], size: 1 }, ...value.tree.slice(1)] })],
  ])('denies %s', async (_name, fragment, mutate) => {
    await expect(proof(change(fragment, mutate))).resolves.toBeNull();
  });
  it('denies main movement during acquisition', async () => {
    let mainReads = 0;
    await expect(proof(path => path.endsWith('/heads/main') && ++mainReads === 2
      ? { ...ref, object: { ...ref.object, sha: stale } } : expectedRead(path))).resolves.toBeNull();
  });
  it('does not read a different PR', async () => {
    await expect(proveNamedDocumentationMergeScope({ repository, number: 2142, head, merge, files,
      read: () => { throw new Error('wrong PR'); } })).resolves.toBeNull();
  });
});

const exactRun = { id: 48434661363, run_attempt: 1, head_sha: head, path: '.github/workflows/ci.yml',
  event: 'pull_request', repository: { full_name: repository }, head_repository: { full_name: repository },
  pull_requests: [{ number, head: { sha: head }, base: { sha: stale, ref: 'main' } }],
  run_started_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-10T00:02:00Z', status: 'completed', conclusion: 'success' };
const jobs = ['full-evidence', 'report', 'exact-head-review-qualification', 'merge-qualification'].map(name => ({
  name, status: 'completed', conclusion: 'success', run_id: exactRun.id, run_attempt: 1, head_sha: head,
}));
const artifact = { id: 12, expired: false, created_at: '2026-12-10T00:01:00Z', name: 'ci-metrics',
  digest: `sha256:${'a'.repeat(64)}`, workflow_run: { id: exactRun.id, head_sha: head } };
const origin = { runId: String(exactRun.id), runAttempt: '1', commit: merge };
const packaged = { schemaVersion: 1, originatingCi: origin, qualityProvenance: { source: 'github-actions', tree, ...origin } };
const runRead = path => {
  if (path.includes('/workflows/')) return { total_count: 1, workflow_runs: [exactRun] };
  if (path.includes('/artifacts?')) return { total_count: 1, artifacts: [artifact] };
  if (path.includes('/jobs?')) return { total_count: jobs.length, jobs };
  return exactRun;
};
const verify = (input = {}) => readNamedDocumentationCiCheckout({
  repository, number, head, read: runRead, download: () => packaged, ...input,
});
describe('authenticated #2141 CI provenance', () => {
  it('accepts the exact complete CI run, not its cached PR base', async () => {
    await expect(verify()).resolves.toEqual({ merge, tree, runId: exactRun.id, attempt: 1 });
  });
  it.each([undefined, { id: exactRun.id, attempt: 1, merge }])(
    'binds jobs with no repeated attempt field to the exact attempt endpoint and artifact: %s', async currentRun => {
      const providerJobs = jobs.map(job => {
        const row = { ...job };
        delete row.run_attempt;
        return row;
      });
      const reads = [];
      const result = await verify({ currentRun, read: path => {
        reads.push(path);
        return path.includes('/jobs?') ? { total_count: providerJobs.length, jobs: providerJobs } : runRead(path);
      } });
      expect(reads).toContain(`${repo}/actions/runs/${exactRun.id}/attempts/1/jobs?per_page=100`);
      expect(result).toEqual({ merge, tree, runId: exactRun.id, attempt: 1 });
    });
  it.each([2, null, '1'])('denies a contradictory per-job attempt field (%s)', async suppliedAttempt => {
    const contradictory = jobs.map(job => ({ ...job, run_attempt: suppliedAttempt }));
    await expect(verify({ read: path => path.includes('/jobs?')
      ? { total_count: contradictory.length, jobs: contradictory } : runRead(path) })).resolves.toBeNull();
  });
  it('denies a different attempt in the authoritative attempt response', async () => {
    await expect(verify({ read: path => path.endsWith('/attempts/1')
      ? { ...exactRun, run_attempt: 2 } : runRead(path) })).resolves.toBeNull();
  });
  it('denies a contradictory per-job run when the attempt field is omitted', async () => {
    const unrelated = jobs.map(job => {
      const row = { ...job, run_id: exactRun.id - 1 };
      delete row.run_attempt;
      return row;
    });
    await expect(verify({ read: path => path.includes('/jobs?')
      ? { total_count: unrelated.length, jobs: unrelated } : runRead(path) })).resolves.toBeNull();
  });
  it.each([
    ['missing', { total_count: 0, artifacts: [] }],
    ['expired', { total_count: 1, artifacts: [{ ...artifact, expired: true }] }],
    ['ambiguous', { total_count: 2, artifacts: [artifact, artifact] }],
  ])('denies %s artifact', async (_reason, metadata) => {
    await expect(verify({ read: path => path.includes('/artifacts?') ? metadata : runRead(path) })).resolves.toBeNull();
  });
  it('denies a replay from a different CI attempt', async () => {
    await expect(verify({ download: () => ({ ...packaged, originatingCi: { ...origin, runAttempt: '2' } }) })).resolves.toBeNull();
  });
  it('denies when live qualification has not completed', async () => {
    const incomplete = jobs.filter(job => job.name !== 'exact-head-review-qualification');
    await expect(verify({ read: path => path.includes('/jobs?')
      ? { total_count: incomplete.length, jobs: incomplete } : runRead(path) })).resolves.toBeNull();
  });
  it('denies the wrong current PR CI checkout', async () => {
    await expect(verify({ currentRun: { id: exactRun.id, attempt: 1, merge: base } })).resolves.toBeNull();
  });
});
