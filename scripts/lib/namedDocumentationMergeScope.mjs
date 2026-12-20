const sha = value => /^[0-9a-f]{40}$/.test(value ?? '');
const identity = entry => [entry.type, entry.mode, entry.sha, entry.size].join(':');

function treeEntries(tree, id) {
  if (!sha(id) || tree?.sha !== id || tree.truncated !== false || !Array.isArray(tree.tree)) return null;
  const map = new Map();
  for (const entry of tree.tree) {
    if (typeof entry?.path !== 'string' || !entry.path || map.has(entry.path) || !sha(entry.sha)
        || !['tree', 'blob', 'commit'].includes(entry.type)) return null;
    map.set(entry.path, entry);
  }
  return map;
}

function exactPinnedChanges(before, after, files) {
  const pinned = new Map(files.map(file => [file.path, file]));
  const entries = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path), next = after.get(path);
    if (old?.type === 'tree' && next?.type === 'tree' && old.mode === next.mode) continue;
    if (old && next && identity(old) === identity(next)) continue;
    const pin = pinned.get(path);
    if (!pin || old?.type !== 'blob' || next?.type !== 'blob' || old.mode !== next.mode
        || old.sha === next.sha || pin.oid !== next.sha || pin.mode !== next.mode || pin.size !== next.size) return null;
    entries.push({ path, oid: next.sha, mode: next.mode, size: next.size, type: 'blob', changeType: 'MODIFIED' });
  }
  return entries.length === files.length ? entries : null;
}

export async function proveNamedDocumentationMergeScope({ repository, number, head, merge, files, read }) {
  if (repository !== 'relativityE/speaksharp' || number !== 2141 || !sha(head) || !sha(merge)
      || !Array.isArray(files) || files.length !== 15 || new Set(files.map(row => row.path)).size !== 15) return null;
  const repo = `/repos/${repository}`;
  const mainRef = `${repo}/git/ref/heads/main`;
  const pullRef = `${repo}/pulls/${number}`;
  const readCommit = id => read(`${repo}/git/commits/${id}`);
  const readTree = id => read(`${repo}/git/trees/${id}?recursive=1`);
  const samePull = pr => pr?.number === number && pr.state === 'open' && pr.head?.sha === head
    && pr.head?.repo?.full_name === repository && pr.base?.repo?.full_name === repository
    && pr.base?.ref === 'main' && pr.merge_commit_sha === merge;
  const sameRef = (ref, id) => ref?.ref === 'refs/heads/main' && ref.object?.type === 'commit' && ref.object.sha === id;
  const [ref, pull, integration, candidate] = await Promise.all([
    read(mainRef), read(pullRef), readCommit(merge), readCommit(head),
  ]);
  const base = ref?.object?.sha;
  if (!sha(base) || !sameRef(ref, base) || !samePull(pull) || integration?.sha !== merge
      || integration.parents?.length !== 2 || integration.parents[0]?.sha !== base || integration.parents[1]?.sha !== head
      || candidate?.sha !== head || !sha(candidate.tree?.sha) || integration.tree?.sha !== candidate.tree.sha) return null;
  const previous = await readCommit(base);
  if (previous?.sha !== base || !sha(previous.tree?.sha)) return null;
  const [oldTree, newTree] = await Promise.all([readTree(previous.tree.sha), readTree(candidate.tree.sha)]);
  const before = treeEntries(oldTree, previous.tree.sha), after = treeEntries(newTree, candidate.tree.sha);
  if (!before || !after) return null;
  const entries = exactPinnedChanges(before, after, files);
  if (!entries) return null;
  const [latest, currentPull] = await Promise.all([read(mainRef), read(pullRef)]);
  if (!sameRef(latest, base) || !samePull(currentPull)) return null;
  return { repository, number, baseSha: base, headSha: head, mergeSha: merge, headRepository: repository,
    baseRef: 'main', treeSha: candidate.tree.sha, complete: true, entries };
}

const positive = id => Number.isSafeInteger(id) && id > 0;

export async function readNamedDocumentationCiCheckout({ repository, number, head, currentRun, mergedOriginal, read, download }) {
  if (repository !== 'relativityE/speaksharp' || number !== 2141 || !sha(head)) return null;
  const historical = mergedOriginal !== undefined;
  if (historical && (currentRun || !sha(mergedOriginal?.base) || !Number.isFinite(mergedOriginal?.mergedAt)
      || typeof mergedOriginal?.downloadReview !== 'function')) return null;
  const repo = `/repos/${repository}`;
  const runPath = `${repo}/actions/runs`;
  let runId = currentRun?.id;
  if (!currentRun) {
    const data = await read(`${repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=100`);
    if (!Array.isArray(data?.workflow_runs) || data.total_count !== data.workflow_runs.length
        || !data.workflow_runs.length || data.workflow_runs.length >= 100) return null;
    [runId] = data.workflow_runs.map(run => run.id).sort((a, b) => b - a);
  }
  if (!positive(runId)) return null;
  const run = await read(`${runPath}/${runId}`);
  const associatesPr = item => Array.isArray(item?.pull_requests)
    && ((item.pull_requests.length === 0 && historical)
      || (item.pull_requests.length === 1 && item.pull_requests[0]?.number === number
        && item.pull_requests[0]?.head?.sha === head && item.pull_requests[0]?.base?.ref === 'main'));
  const isRun = item => item?.id === runId && item.head_sha === head && item.path === '.github/workflows/ci.yml'
    && item.event === 'pull_request' && item.repository?.full_name === repository
    && item.head_repository?.full_name === repository && positive(item.run_attempt) && associatesPr(item);
  if (!isRun(run) || (currentRun ? run.run_attempt !== currentRun.attempt || !sha(currentRun.merge)
    : run.status !== 'completed' || run.conclusion !== 'success')) return null;
  if (historical && !(Date.parse(run.updated_at) <= mergedOriginal.mergedAt)) return null;
  const prefix = `${runPath}/${runId}`;
  const [attempt, jobList, artifacts] = await Promise.all([
    read(`${prefix}/attempts/${run.run_attempt}`),
    read(`${prefix}/attempts/${run.run_attempt}/jobs?per_page=100`),
    read(`${prefix}/artifacts?name=ci-metrics&per_page=100`),
  ]);
  if (!isRun(attempt) || attempt.run_attempt !== run.run_attempt || attempt.run_started_at !== run.run_started_at
      || !Array.isArray(jobList?.jobs) || jobList.total_count !== jobList.jobs.length || jobList.jobs.length >= 100
      || artifacts?.total_count !== 1 || artifacts.artifacts?.length !== 1) return null;
  const required = currentRun ? ['full-evidence'] : ['full-evidence', 'report', 'exact-head-review-qualification', 'merge-qualification'];
  for (const name of required) {
    const jobs = jobList.jobs.filter(job => job.name === name);
    const [job] = jobs;
    // The jobs endpoint is already scoped to the verified attempt. GitHub's documented
    // job rows may omit run_attempt; a contradictory field must still hold.
    if (jobs.length !== 1 || job.status !== 'completed' || job.conclusion !== 'success'
        || job.head_sha !== head || job.run_id !== runId
        || (Object.hasOwn(job, 'run_attempt') && job.run_attempt !== run.run_attempt)) return null;
  }
  const [artifact] = artifacts.artifacts;
  if (artifact?.name !== 'ci-metrics' || !positive(artifact.id) || artifact.expired !== false
      || artifact.workflow_run?.id !== runId || artifact.workflow_run?.head_sha !== head
      || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest ?? '')
      || !(Date.parse(artifact.created_at) >= Date.parse(run.run_started_at))) return null;
  const origin = await download({ artifactId: artifact.id, digest: artifact.digest });
  const observed = origin?.qualityProvenance, ci = origin?.originatingCi;
  if (origin?.schemaVersion !== 1 || ci?.runId !== String(runId) || ci.runAttempt !== String(run.run_attempt)
      || !sha(ci.commit) || (currentRun && currentRun.merge !== ci.commit)
      || observed?.source !== 'github-actions' || observed.runId !== ci.runId || observed.runAttempt !== ci.runAttempt
      || observed.commit !== ci.commit || !sha(observed.tree)) return null;
  const last = await read(`${runPath}/${runId}`);
  if (!isRun(last) || last.run_attempt !== run.run_attempt || (!currentRun
      && (last.status !== 'completed' || last.conclusion !== 'success' || last.updated_at !== run.updated_at))) return null;
  // Merged PRs can disappear from Actions association arrays. The earlier qualified
  // artifact independently binds this PR/head/base and never repairs conflicting links.
  if (historical && !await originalPinnedReviewArtifact({
    repository, number, head, run, prefix, read, ...mergedOriginal,
    job: jobList.jobs.find(row => row.name === 'exact-head-review-qualification'),
  })) return null;
  return { merge: ci.commit, tree: observed.tree, runId, attempt: run.run_attempt };
}

async function originalPinnedReviewArtifact({ repository, number, head, run, prefix, read, base, mergedAt, downloadReview, job }) {
  if (typeof downloadReview !== 'function') return false;
  const name = `review-qualification-${head}`;
  const result = await read(`${prefix}/artifacts?name=${name}&per_page=100`);
  if (result?.total_count !== 1 || result.artifacts?.length !== 1) return false;
  const [artifact] = result.artifacts;
  const createdAt = Date.parse(artifact?.created_at);
  const startedAt = Date.parse(job?.started_at), completedAt = Date.parse(job?.completed_at);
  if (!(startedAt >= Date.parse(run.run_started_at) && completedAt <= Date.parse(run.updated_at)
      && createdAt >= startedAt && createdAt <= completedAt)) return false;
  if (artifact?.name !== name || !positive(artifact.id) || artifact.expired !== false
      || artifact.workflow_run?.id !== run.id || artifact.workflow_run?.head_sha !== head
      || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest ?? '')
      || !(createdAt >= Date.parse(run.run_started_at) && createdAt <= mergedAt)) return false;
  const receipt = await downloadReview({ artifactId: artifact.id, digest: artifact.digest });
  const generatedAt = Date.parse(receipt?.generatedAt), reviewedAt = Date.parse(receipt?.reviewSubmittedAt);
  return receipt?.qualified === true && receipt.repository === repository && receipt.pullRequestNumber === number
    && receipt.baseSha === base && receipt.currentSha === head && receipt.reviewedSha === head
    && receipt.reviewScope === 'pinned_product_release_documentation_evidence' && receipt.reviewStatus === 'completed'
    && ['codex_summary_metadata', 'review_object'].includes(receipt.reviewEvidence)
    && receipt.findingCount === 0 && Array.isArray(receipt.reasons) && receipt.reasons.length === 0
    && generatedAt >= startedAt && generatedAt <= createdAt
    && reviewedAt <= generatedAt && reviewedAt <= mergedAt;
}

// A later push is not a second review of the squash. Authenticate only the exact
// main run currently producing the tested-source receipt; never search for a greener push.
async function readMergedMainPushCheckout({ repository, currentPush, mergedAt, read, download }) {
  const { id, attempt: attemptNumber, sha: push } = currentPush;
  const prefix = `/repos/${repository}/actions/runs/${id}`;
  const matches = run => run?.id === id && run.run_attempt === attemptNumber && run.head_sha === push
    && run.path === '.github/workflows/ci.yml' && run.event === 'push' && run.head_branch === 'main'
    && run.repository?.full_name === repository && run.head_repository?.full_name === repository
    && Date.parse(run.run_started_at) >= mergedAt;
  const run = await read(prefix);
  if (!matches(run)) return null;
  const [attempt, jobList, artifacts] = await Promise.all([
    read(`${prefix}/attempts/${attemptNumber}`),
    read(`${prefix}/attempts/${attemptNumber}/jobs?per_page=100`),
    read(`${prefix}/artifacts?name=ci-metrics&per_page=100`),
  ]);
  if (!matches(attempt) || attempt.run_started_at !== run.run_started_at || !Array.isArray(jobList?.jobs)
      || jobList.total_count !== jobList.jobs.length || jobList.jobs.length >= 100
      || artifacts?.total_count !== 1 || artifacts.artifacts?.length !== 1) return null;
  const jobs = jobList.jobs.filter(job => job?.name === 'full-evidence');
  const [job] = jobs;
  if (jobs.length !== 1 || job.status !== 'completed' || job.conclusion !== 'success'
      || job.run_id !== id || job.head_sha !== push
      || (Object.hasOwn(job, 'run_attempt') && job.run_attempt !== attemptNumber)) return null;
  const [artifact] = artifacts.artifacts;
  if (artifact?.name !== 'ci-metrics' || !positive(artifact.id) || artifact.expired !== false
      || artifact.workflow_run?.id !== id || artifact.workflow_run?.head_sha !== push
      || !/^sha256:[0-9a-f]{64}$/.test(artifact.digest ?? '')
      || !(Date.parse(artifact.created_at) >= Date.parse(run.run_started_at))) return null;
  const origin = await download({ artifactId: artifact.id, digest: artifact.digest });
  const observed = origin?.qualityProvenance, ci = origin?.originatingCi;
  if (origin?.schemaVersion !== 1 || ci?.runId !== String(id) || ci.runAttempt !== String(attemptNumber)
      || ci.commit !== push || observed?.source !== 'github-actions' || observed.runId !== ci.runId
      || observed.runAttempt !== ci.runAttempt || observed.commit !== push || !sha(observed.tree)) return null;
  const last = await read(prefix);
  return matches(last) && last.run_started_at === run.run_started_at ? observed.tree : null;
}

// Strictly post-merge evidence for one named historical documentation PR. The old API PR
// base/file list is not authoritative; the exact prior-tested merge parents and the real
// one-parent squash establish the pre-merge base and postimages independently.
export async function proveNamedDocumentationMergedPush({ repository, number, head, files, currentPush, read, download, downloadReview }) {
  if (repository !== 'relativityE/speaksharp' || number !== 2141 || !sha(head) || !sha(currentPush?.sha)
      || !positive(currentPush.id) || !positive(currentPush.attempt) || currentPush.sha === head
      || !Array.isArray(files) || files.length !== 15 || new Set(files.map(row => row.path)).size !== 15) return null;
  const repo = `/repos/${repository}`, pullPath = `${repo}/pulls/${number}`, push = currentPush.sha;
  const readCommit = id => read(`${repo}/git/commits/${id}`);
  const readTree = id => read(`${repo}/git/trees/${id}?recursive=1`);
  const [pull, squash, candidate] = await Promise.all([read(pullPath), readCommit(push), readCommit(head)]);
  const mergedAt = Date.parse(pull?.merged_at);
  const matches = pr => pr?.number === number && pr.state === 'closed' && pr.merged === true
    && Number.isFinite(mergedAt) && Date.parse(pr.merged_at) === mergedAt
    && pr.merge_commit_sha === push && pr.head?.sha === head && pr.head?.repo?.full_name === repository
    && pr.base?.ref === 'main' && pr.base?.repo?.full_name === repository;
  const base = squash?.parents?.[0]?.sha, tree = squash?.tree?.sha;
  if (!matches(pull) || squash?.sha !== push || squash.parents?.length !== 1 || !sha(base)
      || base === push || base === head || candidate?.sha !== head || !sha(tree) || candidate.tree?.sha !== tree) return null;
  const [original, pushTree, previous] = await Promise.all([
    readNamedDocumentationCiCheckout({ repository, number, head, mergedOriginal: { base, mergedAt, downloadReview }, read, download }),
    readMergedMainPushCheckout({ repository, currentPush, mergedAt, read, download }),
    readCommit(base),
  ]);
  if (!original || original.tree !== tree || pushTree !== tree || previous?.sha !== base || !sha(previous.tree?.sha)) return null;
  const [integration, oldTree, newTree] = await Promise.all([
    readCommit(original.merge), readTree(previous.tree.sha), readTree(tree),
  ]);
  if (integration?.sha !== original.merge || integration.parents?.length !== 2
      || integration.parents[0]?.sha !== base || integration.parents[1]?.sha !== head || integration.tree?.sha !== tree) return null;
  const before = treeEntries(oldTree, previous.tree.sha), after = treeEntries(newTree, tree);
  if (!before || !after) return null;
  const entries = exactPinnedChanges(before, after, files);
  if (!entries || !matches(await read(pullPath))) return null;
  return { repository, number, baseSha: base, headSha: head, mergeSha: push, headRepository: repository,
    baseRef: 'main', treeSha: tree, complete: true, entries, mergedAt: pull.merged_at,
    runId: currentPush.id, attempt: currentPush.attempt };
}
