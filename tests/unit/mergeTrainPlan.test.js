// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { approvalHold, parseHypotheticalApprovals } from '../../scripts/merge-train/approval-record.mjs';
import { prFingerprint } from '../../scripts/merge-train/fingerprint.mjs';
import { planTrain, protectedReasons, REQUIRED_CHECKS } from '../../scripts/merge-train/plan.mjs';
import { requiredCheckStates, toCandidate } from '../../scripts/merge-train/report.mjs';
import { patchHash } from '../../scripts/review-carry-forward.mjs';

const REPO = 'sample/speech';
const MAIN = 'a'.repeat(40);
const HASH = 'f'.repeat(64);
const green = Object.fromEntries(REQUIRED_CHECKS.map(name => [name, 'SUCCESS']));

function candidate(overrides = {}) {
  return {
    number: 10, labeledAt: '2026-12-05T01:00:00Z', isDraft: false, headSha: 'b'.repeat(40), baseRef: 'main',
    baseSha: MAIN, headRepository: REPO, mergeStateStatus: 'CLEAN', files: ['tests/unit/example.test.js'],
    filesComplete: true, unresolvedThreads: 0, threadsComplete: true, checks: { ...green },
    fingerprint: { ok: true, mergeBase: MAIN, hash: HASH }, ...overrides,
  };
}
const record = (overrides = {}) => ({ repository: REPO, pr: 10, patchHash: HASH, scope: 'merge', hypothetical: true, ...overrides });
const plan = (candidates, records = [record()], end = MAIN) =>
  planTrain({ repository: REPO, mainShaAtStart: MAIN, mainShaAtEnd: end, candidates, records });
const only = receipt => receipt.actions[0];

describe('merge-train pilot: approval is bound, never implied', () => {
  it('a queue label with no approval record holds (negative control: the same PR with a record is eligible)', () => {
    expect(only(plan([candidate()], []))).toMatchObject({ action: 'hold', reasons: ['approval_missing'] });
    expect(only(plan([candidate()]))).toMatchObject({ action: 'merge-eligible', executed: false });
  });

  it('a record for another PR, another repository or another scope does not bind', () => {
    expect(only(plan([candidate()], [record({ pr: 11 })])).reasons).toEqual(['approval_missing']);
    expect(only(plan([candidate()], [record({ repository: 'other/repo' })])).reasons).toEqual(['approval_missing']);
    expect(approvalHold([record({ scope: 'deploy' })], { repository: REPO, pr: 10, fingerprint: { ok: true, hash: HASH } }))
      .toBe('approval_scope_not_merge');
  });

  it('a patch that differs from the approved fingerprint holds; a new record for the new patch binds', () => {
    const changed = candidate({ fingerprint: { ok: true, mergeBase: MAIN, hash: 'e'.repeat(64) } });
    expect(only(plan([changed])).reasons).toEqual(['approval_patch_changed']);
    expect(only(plan([changed], [record(), record({ patchHash: 'e'.repeat(64) })])).action).toBe('merge-eligible');
  });

  it('an unavailable fingerprint holds instead of matching', () => {
    const broken = candidate({ fingerprint: { ok: false, reason: 'fingerprint_merge_base_ambiguous' } });
    expect(only(plan([broken])).reasons).toEqual(['fingerprint_merge_base_ambiguous']);
  });

  it('input records are marked hypothetical, and an attempt to widen scope (edge, deploy) is rejected', () => {
    const { records, rejected } = parseHypotheticalApprovals(JSON.stringify([
      { repository: REPO, pr: 10, patchHash: HASH, scope: 'merge' },
      { repository: REPO, pr: 10, patchHash: HASH, scope: 'merge', edge: true },
      { repository: REPO, pr: 10, patchHash: HASH, scope: 'deploy' },
      { repository: REPO, pr: '10', patchHash: HASH, scope: 'merge' },
    ]));
    expect(records).toEqual([{ repository: REPO, pr: 10, patchHash: HASH, scope: 'merge', hypothetical: true }]);
    expect(rejected).toEqual(['approval_1_malformed', 'approval_2_malformed', 'approval_3_malformed']);
    expect(parseHypotheticalApprovals('not json').records).toEqual([]);
  });
});

describe('merge-train pilot: protected classes always hold, whatever a record says', () => {
  it.each([
    ['.github/workflows/ci.yml', 'protected_workflow_or_settings_change'],
    ['.github/CODEOWNERS', 'protected_workflow_or_settings_change'],
    ['backend/supabase/functions/get-ai-suggestions/index.ts', 'protected_edge_change'],
    ['backend/supabase/config.toml', 'protected_edge_change'],
    ['backend/supabase/import_map.json', 'protected_edge_change'],
    ['backend/supabase/migrations/20261205000000_x.sql', 'protected_migration_change'],
    ['backend/supabase/seed.sql', 'protected_supabase_change'],
    ['vercel.json', 'protected_deploy_settings_change'],
  ])('%s → hold %s (negative control: a test-only path is eligible)', (path, reason) => {
    const held = only(plan([candidate({ files: ['tests/unit/a.test.js', path] })]));
    expect(held.action).toBe('hold');
    expect(held.reasons).toContain(reason);
    expect(protectedReasons(['tests/unit/a.test.js'])).toEqual([]);
  });

  it('an unverified changed-file list holds', () => {
    expect(only(plan([candidate({ filesComplete: false })])).reasons).toEqual(['changed_files_unverified']);
  });
});

describe('merge-train pilot: serial, front of queue only', () => {
  it('orders by label time then PR number, acts only on the front, and the rest wait', () => {
    const receipt = plan(
      [candidate({ number: 30, labeledAt: '2026-12-05T01:00:00Z' }), candidate({ number: 20, labeledAt: '2026-12-05T01:00:00Z' }),
        candidate({ number: 10, labeledAt: '2026-12-05T02:00:00Z' })],
      [record({ pr: 10 }), record({ pr: 20 }), record({ pr: 30 })]);
    expect(receipt.front).toBe(20);
    expect(receipt.actions.map(a => [a.pr, a.action])).toEqual([[20, 'merge-eligible'], [30, 'wait'], [10, 'wait']]);
  });

  it('a held PR leaves the queue and the next becomes the front', () => {
    const receipt = plan([candidate({ number: 10, isDraft: true }), candidate({ number: 11, labeledAt: '2026-12-05T03:00:00Z' })],
      [record(), record({ pr: 11 })]);
    expect(receipt.actions.map(a => [a.pr, a.action])).toEqual([[10, 'hold'], [11, 'merge-eligible']]);
  });

  it('a PR with no label time holds rather than jumping the queue', () => {
    expect(only(plan([candidate({ labeledAt: null })])).reasons).toEqual(['queue_label_time_unverified']);
  });
});

describe('merge-train pilot: catch-up is planned, never executed', () => {
  it('behind main → update-branch, executed:false, flags that GITHUB_TOKEN updates do not start CI, and rechecks after', () => {
    const action = only(plan([candidate({ baseSha: 'c'.repeat(40), mergeStateStatus: 'BEHIND' })]));
    expect(action).toMatchObject({ action: 'update-branch', executed: false });
    expect(action.reasons).toContain('github_token_update_does_not_start_ci');
    expect(action.recheckAfterUpdate).toEqual(['exact_head', 'approval_fingerprint', 'current_base', 'required_checks']);
  });
});

describe('merge-train pilot: required checks on the exact head and current base', () => {
  it('all three green and CLEAN → merge-eligible, naming pre-merge-gate as the only merge boundary', () => {
    expect(only(plan([candidate()]))).toMatchObject({ action: 'merge-eligible', mergeBoundary: 'scripts/pre-merge-gate.mjs' });
  });

  it.each(['PENDING', 'SKIPPED', 'NEUTRAL', undefined])('a required check that is %s waits', state => {
    const checks = { ...green, 'merge-qualification': state };
    if (state === undefined) delete checks['merge-qualification'];
    expect(only(plan([candidate({ checks })]))).toMatchObject({ action: 'wait', reasons: ['required_checks_not_green'] });
  });

  it('a failed required check on the current base holds', () => {
    const checks = { ...green, report: 'FAILURE' };
    expect(only(plan([candidate({ checks })])).reasons).toEqual(['required_check_failed']);
  });

  it('a failed required check on a PR that is BEHIND (baseRefOid already reads current main) plans the catch-up, not a hold', () => {
    // GraphQL baseRefOid is the current main tip, not the base the failed check ran on: BEHIND is the verified stale-base signal.
    const checks = { ...green, report: 'FAILURE' };
    const action = only(plan([candidate({ checks, mergeStateStatus: 'BEHIND' })]));
    expect(action).toMatchObject({ action: 'update-branch', executed: false });
    expect(action.reasons).toContain('behind_main');
    // Negative control: the same failure on a PR that is current still holds.
    expect(only(plan([candidate({ checks, mergeStateStatus: 'BLOCKED' })])).reasons).toEqual(['required_check_failed']);
  });

  it('green but not CLEAN waits', () => {
    expect(only(plan([candidate({ mergeStateStatus: 'BLOCKED' })]))).toMatchObject({ action: 'wait', reasons: ['merge_state_blocked'] });
  });

  it('check runs from another commit are ignored, and disagreeing duplicates are not green', () => {
    const pr = check => ({ headRefOid: 'b'.repeat(40), commits: { nodes: [{ commit: { oid: check.oid, statusCheckRollup: { contexts: {
      pageInfo: { hasNextPage: false }, nodes: check.nodes } } } }] } });
    const run = (name, conclusion) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });
    expect(requiredCheckStates(pr({ oid: 'c'.repeat(40), nodes: [run('report', 'SUCCESS')] }))).toEqual({});
    expect(requiredCheckStates(pr({ oid: 'b'.repeat(40), nodes: [run('report', 'SUCCESS'), run('report', 'FAILURE')] })))
      .toEqual({ report: 'CONFLICTING' });
  });
});

describe('merge-train pilot: other holds', () => {
  it.each([
    [{ isDraft: true }, 'draft'],
    [{ unresolvedThreads: 1 }, 'unresolved_review_threads'],
    [{ threadsComplete: false }, 'review_threads_unverified'],
    [{ mergeStateStatus: 'DIRTY' }, 'merge_conflict'],
    [{ baseRef: 'release' }, 'base_not_main'],
    [{ headRepository: 'fork/speech' }, 'fork_or_foreign_head'],
  ])('%o → hold %s', (overrides, reason) => {
    expect(only(plan([candidate(overrides)]))).toMatchObject({ action: 'hold', reasons: [reason] });
  });

  it('main moving between reads holds everything (negative control: the same read with a stable main is eligible)', () => {
    expect(only(plan([candidate()], [record()], 'd'.repeat(40)))).toMatchObject({ action: 'hold', reasons: ['base_moved'] });
    expect(only(plan([candidate()], [record()], MAIN)).action).toBe('merge-eligible');
  });
});

describe('merge-train pilot: fingerprint is the PR own diff from the verified merge base', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-train-fp-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).toString().trim();
  const commit = (file, text, message) => { writeFileSync(join(dir, file), text); git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };

  git('init', '-q', '-b', 'main');
  const base = commit('app.txt', 'one\n', 'base');
  git('checkout', '-q', '-b', 'pr');
  const head = commit('feature.txt', 'feature\n', 'pr change');
  git('checkout', '-q', 'main');
  const movedMain = commit('other.txt', 'unrelated\n', 'unrelated main work');
  const original = prFingerprint(dir, base, head);

  it('unrelated main movement leaves a behind branch alone (negative control: hashing against the main tip would change it)', () => {
    const behind = prFingerprint(dir, movedMain, head);
    expect(original.ok).toBe(true);
    expect(behind).toEqual(original);
    expect(patchHash(dir, movedMain, head)).not.toBe(original.hash);
  });

  it('a clean catch-up merge of main leaves the fingerprint alone', () => {
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    const caughtUp = git('rev-parse', 'HEAD');
    const after = prFingerprint(dir, movedMain, caughtUp);
    expect(after.hash).toBe(original.hash);
    expect(after.mergeBase).toBe(movedMain);
  });

  it('a changed blob changes the fingerprint', () => {
    const edited = commit('feature.txt', 'feature!\n', 'one byte');
    expect(prFingerprint(dir, movedMain, edited).hash).not.toBe(original.hash);
  });

  it('a changed file mode changes the fingerprint', () => {
    git('checkout', '-q', '-b', 'mode', head);
    chmodSync(join(dir, 'feature.txt'), 0o755);
    git('add', '-A');
    git('commit', '-q', '-m', 'mode only');
    expect(prFingerprint(dir, movedMain, git('rev-parse', 'HEAD')).hash).not.toBe(original.hash);
  });
});

describe('merge-train pilot: a rename is classified on both sides (GraphQL lists only the destination path)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'merge-train-rename-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).toString().trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'vercel.json'), '{"rewrites":[]}\n');
  writeFileSync(join(dir, 'notes.md'), 'notes\n');
  git('add', '-A'); git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  const renameTo = (from, to, branch) => {
    git('checkout', '-q', '-b', branch, base);
    execFileSync('mkdir', ['-p', join(dir, 'archive')]);
    git('mv', from, to); git('commit', '-q', '-m', `move ${from}`);
    return git('rev-parse', 'HEAD');
  };
  const graphqlPr = (headRefOid, destination) => ({
    number: 10, isDraft: false, headRefOid, baseRefName: 'main', baseRefOid: base, mergeStateStatus: 'CLEAN',
    headRepository: { nameWithOwner: REPO },
    timelineItems: { nodes: [{ createdAt: '2026-12-05T01:00:00Z', label: { name: 'merge-train' } }] },
    files: { nodes: [{ path: destination }], pageInfo: { hasNextPage: false } },
    reviewThreads: { nodes: [], pageInfo: { hasNextPage: false } },
    commits: { nodes: [{ commit: { oid: headRefOid, statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false },
      nodes: REQUIRED_CHECKS.map(name => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS' })) } } } }] },
  });
  const planFor = (from, to, branch) => {
    const head = renameTo(from, to, branch);
    const c = toCandidate(graphqlPr(head, to), { label: 'merge-train', mainSha: base, cwd: dir, fetchObjects: false });
    const records = [record({ patchHash: c.fingerprint.hash })];
    return only(planTrain({ repository: REPO, mainShaAtStart: base, mainShaAtEnd: base, candidates: [c], records }));
  };

  it('moving vercel.json into an unprotected folder holds as a deploy-settings change, not merge-eligible', () => {
    expect(planFor('vercel.json', 'archive/vercel.json', 'rename-protected'))
      .toMatchObject({ action: 'hold', reasons: ['protected_deploy_settings_change'] });
  });

  it('negative control: the same move of an unprotected file stays merge-eligible', () => {
    expect(planFor('notes.md', 'archive/notes.md', 'rename-plain')).toMatchObject({ action: 'merge-eligible' });
  });
});

describe('merge-train pilot: read-only by construction', () => {
  const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const sources = ['scripts/merge-train/plan.mjs', 'scripts/merge-train/report.mjs', 'scripts/merge-train/approval-record.mjs',
    'scripts/merge-train/fingerprint.mjs'].map(read).join('\n');

  it('the scripts contain no GitHub mutation, merge, branch update, label or comment write', () => {
    expect(sources).not.toMatch(/\bmutation\b|mergePullRequest|updatePullRequestBranch|update-branch['"]?\s*\)|addLabels|addComment|gh['"]?,?\s*\[?['"]?pr['"]?,?\s*['"]merge/);
    expect(sources).not.toMatch(/method:\s*['"](PUT|PATCH|DELETE)['"]/);
    expect(sources).not.toMatch(/\bgit['"]?,\s*\[['"](push|merge|commit|checkout|reset)['"]/);
  });

  it('the workflow is dispatch-only with read scopes only and no secrets', () => {
    const workflow = read('.github/workflows/diagnostics.yml');
    const archive = read('product_release/evidence/retained/workflow-contracts/merge-train-dry-run.yml');
    const [, job] = workflow.split(/^ {2}merge-train-plan:\s*$/m);
    const original = archive.split(/^ {2}plan:\s*$/m)[1].trim();
    expect(workflow).toMatch(/^on:\n {2}workflow_dispatch:/m);
    expect(workflow).not.toMatch(/^\s+(push|pull_request|pull_request_target|schedule|workflow_run|issue_comment):/m);
    expect(job).toMatch(/needs: verify-selection/);
    expect(job).toMatch(/inputs.check == 'merge-train-plan' && github.ref == 'refs\/heads\/main'/);
    expect(job).not.toMatch(/:\s*write\b|secrets\./);
    expect(job).toMatch(/permissions:\n {6}contents: read\n {6}pull-requests: read\n {6}checks: read/);
    const pins = JSON.parse(read('.github/action-pins.json'));
    const projected = original.replace(/^([ \t]*-?[ \t]*uses:[ \t]*)([^ \t#\n]+)$/gm, (line, prefix, tag) => {
      if (!Object.hasOwn(pins, tag)) return line;
      return `${prefix}${pins[tag]} # ${tag.split('@').at(-1)}`;
    });
    expect(job.trim().endsWith(projected)).toBe(true);
    expect(job).toMatch(/persist-credentials: false/);
  });
});
