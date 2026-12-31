// Post-merge reuse of a pull request's own green CI, for main's first push run of an ordinary squash merge.
// A read-only decision: it posts no check and authorizes no release. The required-job list is not changed by it.
//
// verifyMergedSource derives, from GitHub's own commit, pull request and run records, that the merged commit has the
// exact content one fully EXECUTED pull request run tested: the integration commit named by a step of that run's `scope`
// job, that commit's parents and its tree. It reads no artifact, so scripts/production-release-policy.mjs repeats it at
// release time (artifacts are kept for a day). verifyMergedEngineering, run once by main's `scope` job, also requires
// that run's saved evidence origin to name the same commit and tree.
//
// Anything else is a full run: a direct or forced push, a second attempt ("Re-run all jobs" is the way to a fully
// executed main at the same commit), a changed workflow, verifier or dependency file, or an unreadable record.
import { FULL_LANE_PATTERNS } from '../ci-change-scope.mjs';
import { READY_REUSE_REQUIRED } from './ciReadyReuseRun.mjs';
import { execFileSync } from 'node:child_process';

const REPO = 'relativityE/speaksharp';
const CI = '.github/workflows/ci.yml';
const API = `/repos/${REPO}`;
const SHA = /^(?!0{40}$)[0-9a-f]{40}$/;
const TESTED_STEP = /^Tested commit ([0-9a-f]{40})$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const MAX_ARCHIVE = 25_000_000;
export const MERGED_KIND = 'verified-merged-engineering-reuse';
// The pull request run must have executed all of these itself; a run that was a reuse has skipped jobs and never counts.
export const MERGED_SOURCE_JOBS = Object.freeze([
    ...READY_REUSE_REQUIRED, 'exact-head-review-qualification', 'merge-qualification',
]);
// A pull request that touches any control path is executed again on main. The classes are the change classifier's own
// (CI, every script, dependency manifests at any depth, build and test configuration, migrations); the rest are the
// evidence inputs that list leaves out. tests/unit/ciMergedEvidence.test.js walks what ci.yml really runs against this.
export const FULL_RUN_PATTERNS = Object.freeze([...FULL_LANE_PATTERNS,
    /^tools\//, /(^|\/)\.npmrc$/, /(^|\/)\.nvmrc$/, /(^|\/)requirements[^/]*\.txt$/, /\.config\.[cm]?[jt]s$/,
    /^frontend\/tests\/setup\.ts$/,
]);
// Main's `scope`, `report` and `merge-qualification` jobs each end a carried run with one step of this exact name, so
// GitHub's job record keeps which source main accepted after the receipt expires.
const WITNESS = 'Carried evidence: ';
export const carriedWitness = ({ runId, attempt, headSha, testedSha }, target) =>
    `run ${runId} attempt ${attempt} head ${headSha} tested ${testedSha} for main ${target}`;
export const isCarriedWitness = (job, text) => {
    const steps = Array.isArray(job?.steps) ? job.steps.filter(step => step?.name?.startsWith?.(WITNESS)) : [];
    return steps.length === 1 && steps[0].name === WITNESS + text && steps[0].status === 'completed' && steps[0].conclusion === 'success';
};

const positive = value => Number.isSafeInteger(value) && value > 0;
const validSha = value => typeof value === 'string' && SHA.test(value);
const date = value => typeof value === 'string' ? Date.parse(value) : Number.NaN;
const hold = reason => ({ eligible: false, reason });
class Refusal extends Error {}
const need = (fact, reason) => { if (!fact) throw new Refusal(reason); };
const refused = error => hold(error instanceof Refusal ? error.message : 'merged-evidence-unavailable');

async function mergedPull(sha, read) {
    const pulls = await read(`${API}/commits/${sha}/pulls?per_page=100`);
    need(Array.isArray(pulls) && pulls.length < 100, 'merged-pr-unproven');
    const merged = pulls.filter(p => p?.merged_at && p.merge_commit_sha === sha && p.base?.ref === 'main'
        && p.base.repo?.full_name === REPO && p.head?.repo?.full_name === REPO);
    need(merged.length === 1 && positive(merged[0].number) && validSha(merged[0].head.sha)
        && Number.isFinite(date(merged[0].merged_at)), 'merged-pr-unproven');
    return { number: merged[0].number, head: merged[0].head.sha, mergedAt: date(merged[0].merged_at) };
}

async function executedRun(pull, read) {
    const listing = `${API}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${pull.head}&per_page=100`;
    const newest = async () => {
        const list = await read(listing);
        const runs = list?.workflow_runs;
        need(Array.isArray(runs) && runs.length > 0 && runs.length <= 100 && list.total_count === runs.length
            && runs.every(r => positive(r?.id) && r.head_sha === pull.head && r.event === 'pull_request' && Number.isFinite(date(r.created_at)))
            && new Set(runs.map(r => r.id)).size === runs.length, 'source-run-list-incomplete');
        // Newest only. Never search past a failed, running or reused run to an older green one.
        return [...runs].sort((a, b) => date(b.created_at) - date(a.created_at) || b.id - a.id)[0];
    };
    const run = await newest();
    need(run.path === CI && run.repository?.full_name === REPO && run.head_repository?.full_name === REPO
        && positive(run.run_attempt) && run.status === 'completed' && run.conclusion === 'success', 'source-run-not-green');
    // The evidence the merge was decided on, never a run or re-run started after it.
    need(date(run.created_at) < pull.mergedAt, 'source-run-after-merge');
    const attempt = await read(`${API}/actions/runs/${run.id}/attempts/${run.run_attempt}`);
    const began = date(attempt?.run_started_at), ended = date(run.updated_at);
    need(attempt?.id === run.id && attempt.run_attempt === run.run_attempt && attempt.head_sha === pull.head
        && attempt.status === 'completed' && attempt.conclusion === 'success' && began <= ended, 'source-attempt-not-exact');
    need(began < pull.mergedAt, 'source-run-after-merge');
    const listed = await read(`${API}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    const jobs = listed?.jobs;
    need(Array.isArray(jobs) && jobs.length <= 100 && listed.total_count === jobs.length
        && jobs.every(j => positive(j?.id)) && new Set(jobs.map(j => j.id)).size === jobs.length, 'source-jobs-incomplete');
    for (const name of MERGED_SOURCE_JOBS) {
        const [job, ...others] = jobs.filter(j => j.name === name);
        need(job && !others.length && job.run_id === run.id && job.head_sha === pull.head
            && (!Object.hasOwn(job, 'run_attempt') || job.run_attempt === run.run_attempt)
            && job.status === 'completed' && job.conclusion === 'success'
            && date(job.started_at) >= began && date(job.completed_at) >= date(job.started_at)
            && date(job.completed_at) <= ended, 'source-job-not-executed');
        need(date(job.completed_at) <= pull.mergedAt, 'source-job-after-merge');
    }
    const steps = jobs.find(j => j.name === 'scope').steps;
    const tested = Array.isArray(steps) ? steps.filter(step => step?.name?.startsWith?.('Tested commit')) : [];
    const checkoutHead = TESTED_STEP.exec(tested[0]?.name)?.[1];
    need(tested.length === 1 && validSha(checkoutHead) && tested[0].status === 'completed' && tested[0].conclusion === 'success',
        'tested-commit-unrecorded');
    const latest = await newest();
    need(latest.id === run.id && latest.run_attempt === run.run_attempt && latest.status === 'completed'
        && latest.conclusion === 'success' && latest.updated_at === run.updated_at, 'source-run-superseded');
    return { runId: run.id, attempt: run.run_attempt, checkoutHead };
}

/** Which executed pull request run tested exactly the content of this merged main commit. No artifact is read. */
export async function verifyMergedSource({ sha, read } = {}) {
    try {
        need(validSha(sha) && typeof read === 'function', 'merged-commit-unproven');
        const commit = await read(`${API}/git/commits/${sha}`);
        const before = commit?.parents?.[0]?.sha, tree = commit?.tree?.sha;
        need(commit?.sha === sha && commit.parents.length === 1 && validSha(before) && validSha(tree), 'merged-commit-unproven');
        const pull = await mergedPull(sha, read);
        const head = await read(`${API}/git/commits/${pull.head}`);
        need(head?.sha === pull.head && head.tree?.sha === tree, 'merged-tree-differs');
        const compared = await read(`${API}/compare/${before}...${pull.head}`);
        need(compared?.status === 'ahead' && compared.behind_by === 0 && compared.base_commit?.sha === before
            && compared.merge_base_commit?.sha === before, 'tested-head-not-on-previous-main');
        // GitHub lists at most 300 files; a full list may be cut short.
        need(Array.isArray(compared.files) && compared.files.length < 300
            && compared.files.every(f => typeof f?.filename === 'string'), 'changed-files-unproven');
        const changed = compared.files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean));
        need(!changed.some(file => FULL_RUN_PATTERNS.some(path => path.test(file))), 'evidence-inputs-changed');
        const run = await executedRun(pull, read);
        // The commit that was really checked out and tested, not only the pull request head.
        const tested = await read(`${API}/git/commits/${run.checkoutHead}`);
        need(tested?.sha === run.checkoutHead && tested.parents?.length === 2 && tested.parents[0].sha === before
            && tested.parents[1].sha === pull.head && tested.tree?.sha === tree, 'tested-integration-tree-differs');
        return { eligible: true, pr: pull.number, before, tree, source: { head: pull.head, ...run } };
    } catch (error) { return refused(error); }
}

const localCommit = (root, sha) => {
    const [tree, parents] = execFileSync('git', ['--no-replace-objects', 'show', '-s', '--format=%T%n%P', sha],
        { cwd: root, encoding: 'utf8', timeout: 10_000 }).split('\n');
    return { tree, parents: parents.split(' ').filter(Boolean) };
};

/** Main's first push run only: the source above, plus the integration commit and tree that run recorded. */
export async function verifyMergedEngineering({ root, repository, eventName, event, checkoutHead, runAttempt, read,
    readArtifact, readCommit = localCommit } = {}) {
    try {
        need(repository === REPO && eventName === 'push' && event?.ref === 'refs/heads/main' && event.forced === false
            && event.created === false && event.deleted === false && event.repository?.full_name === REPO
            && validSha(event.before) && validSha(event.after) && event.after === checkoutHead, 'not-an-ordinary-main-push');
        need(runAttempt === 1, 'later-attempt-runs-in-full');
        const local = readCommit(root, checkoutHead);
        need(local.parents.length === 1 && local.parents[0] === event.before, 'not-one-merge-on-previous-main');
        const verified = await verifyMergedSource({ sha: checkoutHead, read });
        if (!verified.eligible) return verified;
        need(verified.before === event.before && verified.tree === local.tree, 'merged-tree-differs');

        const { source } = verified;
        const listed = await read(`${API}/actions/runs/${source.runId}/artifacts?name=ci-metrics&per_page=100`);
        const [artifact] = Array.isArray(listed?.artifacts) ? listed.artifacts : [];
        need(listed?.total_count === 1 && listed.artifacts.length === 1 && artifact.name === 'ci-metrics' && positive(artifact.id)
            && artifact.expired === false && positive(artifact.size_in_bytes) && artifact.size_in_bytes <= MAX_ARCHIVE
            && DIGEST.test(artifact.digest ?? '') && artifact.workflow_run?.id === source.runId
            && artifact.workflow_run.head_sha === source.head && typeof readArtifact === 'function', 'source-receipt-missing-or-expired');
        const origin = await readArtifact({ runId: source.runId, artifactId: artifact.id, digest: artifact.digest });
        const recorded = origin?.originatingCi, observed = origin?.qualityProvenance;
        need(origin?.schemaVersion === 1 && origin.comparisonBase === event.before && recorded?.commit === source.checkoutHead
            && recorded.runId === String(source.runId) && recorded.runAttempt === String(source.attempt)
            && observed?.source === 'github-actions' && observed.commit === recorded.commit
            && observed.runId === recorded.runId && observed.runAttempt === recorded.runAttempt, 'source-receipt-identity-mismatch');
        need(observed.tree === local.tree, 'tested-integration-tree-differs');
        return { eligible: true, kind: MERGED_KIND, repository, pr: verified.pr,
            source: { ...source, tree: observed.tree, artifactId: artifact.id, artifactDigest: artifact.digest },
            target: { head: checkoutHead, before: event.before, tree: local.tree } };
    } catch (error) { return refused(error); }
}

/** The `report` and `merge-qualification` jobs accept only the receipt this same first attempt wrote. */
export function acceptMergedAudit(proof, env) {
    return proof?.eligible === true && proof.kind === MERGED_KIND && proof.repository === REPO
        && env.GITHUB_REPOSITORY === REPO && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === 'refs/heads/main'
        && validSha(proof.target?.head) && proof.target.head === env.GITHUB_SHA
        && validSha(proof.target.before) && proof.target.before === env.PR_BEFORE_SHA
        && validSha(proof.target.tree) && proof.source?.tree === proof.target.tree
        && positive(proof.pr) && validSha(proof.source.head) && validSha(proof.source.checkoutHead)
        && positive(proof.source.runId) && proof.source.runId !== Number(env.GITHUB_RUN_ID) && positive(proof.source.attempt)
        && positive(proof.source.artifactId) && DIGEST.test(proof.source.artifactDigest ?? '')
        && /^[1-9]\d*$/.test(proof.runId ?? '') && proof.runId === env.GITHUB_RUN_ID
        && proof.runAttempt === '1' && env.GITHUB_RUN_ATTEMPT === '1';
}
