#!/usr/bin/env node
// Merge-train pilot CLI: read live state, print what a serial train WOULD do. Read-only.
//
// It performs no GitHub write: no branch update, no merge, no label/comment/status. Its only git side
// effect is fetching PR head objects into the local checkout, so the fingerprint can be computed.
// Approval records come from MERGE_TRAIN_APPROVALS_JSON (or --approvals <file>) and are HYPOTHETICAL.
//
// Token scopes this needs, each for a named read:
//   contents: read       checkout and `git fetch` of PR heads (fingerprint objects)
//   pull-requests: read  PR state, label timeline, changed files, review threads
//   checks: read         check runs in the head commit's status rollup (the three required checks)
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseHypotheticalApprovals } from './approval-record.mjs';
import { prChangedPaths, prFingerprint } from './fingerprint.mjs';
import { planTrain, REQUIRED_CHECKS } from './plan.mjs';

export const QUEUE_LABEL = 'merge-train';

const MAIN_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){ref(qualifiedName:"refs/heads/main"){target{oid}}}}`;
const QUEUE_QUERY = `query($owner:String!,$name:String!,$label:String!){repository(owner:$owner,name:$name){
ref(qualifiedName:"refs/heads/main"){target{oid}}
pullRequests(states:OPEN,labels:[$label],first:50){pageInfo{hasNextPage} nodes{
number isDraft headRefOid baseRefName baseRefOid mergeStateStatus headRepository{nameWithOwner}
timelineItems(itemTypes:[LABELED_EVENT],last:50){nodes{... on LabeledEvent{createdAt label{name}}}}
files(first:100){nodes{path} pageInfo{hasNextPage}}
reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage}}
commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){pageInfo{hasNextPage} nodes{__typename ... on CheckRun{name status conclusion}}}}}}}
}}}}`;

async function graphql(token, query, variables) {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'merge-train-pilot' },
    body: JSON.stringify({ query, variables }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.errors?.length || !payload.data?.repository) throw new Error('github_graphql_unavailable');
  return payload.data.repository;
}

/** Latest time the queue label was applied. A label removed and re-added goes to the back. */
function labeledAt(pr, label) {
  const times = (pr.timelineItems?.nodes ?? []).filter(n => n?.label?.name === label).map(n => n.createdAt);
  return times.length ? times[times.length - 1] : null;
}

/** Required check → conclusion, from check runs on the exact head. Duplicates must agree, or it is not green. */
export function requiredCheckStates(pr) {
  const commit = pr.commits?.nodes?.[0]?.commit;
  const contexts = commit?.statusCheckRollup?.contexts;
  const out = {};
  if (!commit || commit.oid !== pr.headRefOid || contexts?.pageInfo?.hasNextPage) return out;
  for (const node of contexts?.nodes ?? []) {
    if (node?.__typename !== 'CheckRun' || !REQUIRED_CHECKS.includes(node.name)) continue;
    const state = node.status === 'COMPLETED' ? node.conclusion : 'PENDING';
    out[node.name] = out[node.name] && out[node.name] !== state ? 'CONFLICTING' : state;
  }
  return out;
}

function fetchHead(cwd, number) {
  const result = spawnSync('git', ['fetch', '-q', '--no-tags', 'origin', `+refs/pull/${number}/head:refs/merge-train/pr-${number}`],
    { cwd, timeout: 120_000 });
  return !result.error && result.status === 0;
}

export function toCandidate(pr, { label, mainSha, cwd, fetchObjects }) {
  const fetched = fetchObjects ? fetchHead(cwd, pr.number) : true;
  const fingerprint = fetched ? prFingerprint(cwd, mainSha, pr.headRefOid) : { ok: false, reason: 'fingerprint_head_fetch_failed' };
  // GraphQL names only a rename's destination; git (renames off) adds the source side. Without git paths, files are unverified.
  const gitPaths = fingerprint.ok ? prChangedPaths(cwd, fingerprint.mergeBase, pr.headRefOid) : { ok: false };
  const graphqlPaths = (pr.files?.nodes ?? []).map(n => n.path);
  return {
    number: pr.number,
    labeledAt: labeledAt(pr, label),
    isDraft: pr.isDraft,
    headSha: pr.headRefOid,
    baseRef: pr.baseRefName,
    baseSha: pr.baseRefOid,
    headRepository: pr.headRepository?.nameWithOwner ?? null,
    mergeStateStatus: pr.mergeStateStatus,
    files: [...new Set([...graphqlPaths, ...(gitPaths.ok ? gitPaths.paths : [])])].sort(),
    filesComplete: pr.files?.pageInfo?.hasNextPage === false && gitPaths.ok,
    unresolvedThreads: (pr.reviewThreads?.nodes ?? []).filter(n => !n.isResolved).length,
    threadsComplete: pr.reviewThreads?.pageInfo?.hasNextPage === false,
    checks: requiredCheckStates(pr),
    fingerprint,
  };
}

function summary(receipt) {
  const lines = [
    '## Merge train: read-only pilot',
    '',
    `Main: \`${receipt.mainSha}\`. Approvals: hypothetical, not authenticated. Writes: none.`,
    '',
    '| PR | Planned action (not executed) | Reasons |',
    '|---|---|---|',
    ...receipt.actions.map(a => `| #${a.pr} | ${a.action} | ${a.reasons.join(', ')} |`),
  ];
  if (!receipt.actions.length) lines.push('| none | none | queue empty |');
  return `${lines.join('\n')}\n`;
}

export async function main(env = process.env, argv = process.argv.slice(2)) {
  const repository = env.GITHUB_REPOSITORY;
  const token = env.GITHUB_TOKEN;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') || !token) throw new Error('merge_train_env_missing');
  const [owner, name] = repository.split('/');
  const label = env.MERGE_TRAIN_LABEL || QUEUE_LABEL;
  const approvalsFile = argv[argv.indexOf('--approvals') + 1];
  const approvalsJson = argv.includes('--approvals') ? readFileSync(approvalsFile, 'utf8') : (env.MERGE_TRAIN_APPROVALS_JSON || '[]');
  const { records, rejected } = parseHypotheticalApprovals(approvalsJson);
  const cwd = process.cwd();
  const fetchObjects = env.MERGE_TRAIN_FETCH !== '0';

  const queue = await graphql(token, QUEUE_QUERY, { owner, name, label });
  const mainShaAtStart = queue.ref?.target?.oid;
  if (fetchObjects) spawnSync('git', ['fetch', '-q', '--no-tags', 'origin', 'main'], { cwd, timeout: 120_000 });
  const candidates = queue.pullRequests.nodes.map(pr => toCandidate(pr, { label, mainSha: mainShaAtStart, cwd, fetchObjects }));
  const mainShaAtEnd = (await graphql(token, MAIN_QUERY, { owner, name })).ref?.target?.oid;

  const receipt = planTrain({ repository, mainShaAtStart, mainShaAtEnd, candidates, records });
  receipt.queueComplete = queue.pullRequests.pageInfo.hasNextPage === false;
  receipt.rejectedApprovalInputs = rejected;
  if (!receipt.queueComplete) {
    receipt.front = null;
    receipt.actions = receipt.actions.map(a => ({ pr: a.pr, action: 'hold', reasons: ['queue_unverified'] }));
  }
  if (env.MERGE_TRAIN_RECEIPT_FILE) writeFileSync(env.MERGE_TRAIN_RECEIPT_FILE, `${JSON.stringify(receipt, null, 2)}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary(receipt));
  process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  return receipt;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(error => {
    process.stderr.write(`merge-train pilot: ${error.message}\n`);
    process.exit(1);
  });
}
