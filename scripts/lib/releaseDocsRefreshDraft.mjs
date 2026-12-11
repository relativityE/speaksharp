// Read and plan one candidate-doc draft. All runner and publisher effects are caller-supplied.
import { execFileSync } from 'node:child_process';
import { validateReleaseRecordFile, RELEASE_RECORDS_DIR } from './releaseRecordFile.mjs';
import { planReleaseDocsRefresh, readBaseline } from './releaseDocsRefreshPlan.mjs';
import { downloadRecord } from '../save-release-record.mjs';

const REPO = 'relativityE/speaksharp';
const BRANCH = 'automation/release-docs-refresh';
const SHA = /^[0-9a-f]{40}$/;
const STATUS = 'product_release/RELEASE_STATUS.md';
const ROADMAP = 'product_release/ROADMAP.md';
const RELEASE_RECORD = /^product_release\/release-records\/[0-9a-f]{40}-candidate-run\d+-\d+\.json$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const githubRun = (runId, attempt) => JSON.parse(execFileSync('gh',
    ['api', `repos/${REPO}/actions/runs/${runId}/attempts/${attempt}`],
    { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] }));

export function gitRefreshReader(cwd) {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
    const readMainSha = () => git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}').trim();
    const readMain = () => {
        const mainSha = readMainSha();
        if (!SHA.test(mainSha)) throw new Error('invalid origin/main identity');
        const releaseStatus = git('show', `${mainSha}:${STATUS}`);
        const roadmap = git('show', `${mainSha}:${ROADMAP}`);
        const baseline = readBaseline(releaseStatus);
        if (readBaseline(roadmap) !== baseline) throw new Error('paired currency baselines differ');
        // merge-base compares Git commits, not claims supplied by the record/event.
        if (git('merge-base', baseline, mainSha).trim() !== baseline) throw new Error('baseline is not an ancestor of origin/main');
        return { mainSha, releaseStatus, roadmap, history: { baseline, head: mainSha, isAncestor: true,
            distance: Number(git('rev-list', '--count', `${baseline}..${mainSha}`).trim()) } };
    };
    const readSaved = (mainSha, path) => {
        if (!SHA.test(mainSha) || !RELEASE_RECORD.test(path)) throw new Error('invalid record read identity');
        if (!git('ls-tree', '--name-only', mainSha, '--', path).trim()) return undefined;
        // Do not follow symlinks or silently ignore a failed read.
        if (!/^100644 blob [0-9a-f]{40}\t/.test(git('ls-tree', mainSha, '--', path))) {
            throw new Error('existing record is not a regular file');
        }
        return git('show', `${mainSha}:${path}`);
    };
    return { readMain, readMainSha, readSaved, readRun: githubRun, readArtifact: downloadRecord };
}

function fromTrustedRecorder(run, runId, attempt, mainSha) {
    return run?.id === runId && run?.run_attempt === attempt && run?.head_sha === mainSha
        && run?.repository?.full_name === REPO && run?.head_repository?.full_name === REPO
        && run?.head_branch === 'main' && run?.path === '.github/workflows/release-record.yml'
        && run?.event === 'workflow_run' && run?.status === 'completed' && run?.conclusion === 'success';
}

export async function prepareReleaseDocsDraft({ repository, branch, runId, attempt }, ports) {
    if (repository !== REPO || branch !== 'main' || !positive(runId) || !positive(attempt)) {
        return { state: 'HOLD', reason: 'untrusted_event_scope' };
    }
    const main = await ports.readMain();
    // Don't consume an artifact on the automatic refresh's own one-behind push.
    if (main.history.distance < 3) return planReleaseDocsRefresh(main);
    const recordRun = await ports.readRun(runId, attempt);
    if (!fromTrustedRecorder(recordRun, runId, attempt, main.mainSha)) return { state: 'HOLD', reason: 'untrusted_or_stale_record_run' };
    const recordText = await ports.readArtifact(runId, attempt);
    const checked = validateReleaseRecordFile(recordText);
    if (!checked.ok || checked.version !== 'v2') return { state: 'HOLD', reason: 'invalid_record' };
    const { record } = JSON.parse(recordText);
    if (record.state !== 'CANDIDATE' || record.releaseSha !== main.mainSha) return { state: 'HOLD', reason: 'not_exact_main_candidate' };
    const ciRun = await ports.readRun(record.ci.runId, record.ci.attempt);
    const existingRecordText = await ports.readSaved(main.mainSha, `${RELEASE_RECORDS_DIR}/${checked.fileName}`);
    const plan = planReleaseDocsRefresh({ ...main, recordText, recordRun, ciRun, existingRecordText });
    if (plan.state !== 'PLAN') return plan;
    const existing = await ports.readOpenPrs(REPO, BRANCH, 'main');
    if (!Array.isArray(existing) || existing.length > 1) throw new Error('unexpected existing draft query response');
    if (existing.length) {
        const pr = existing[0];
        if (pr?.state !== 'open' || pr.base?.repo?.full_name !== REPO || pr.head?.repo?.full_name !== REPO
            || pr.base?.ref !== 'main' || pr.head?.ref !== BRANCH || !positive(pr.number)) throw new Error('unexpected existing PR identity');
        return { state: 'EXISTS', number: pr.number };
    }
    if (await ports.readBranch(REPO, BRANCH) !== null) return { state: 'HOLD', reason: 'reserved_branch_already_exists' };
    if (await ports.readRemoteMainSha(REPO) !== plan.baseSha) return { state: 'HOLD', reason: 'main_moved_before_open' };
    // Publisher must atomically create (never force-update) the reserved head, re-read its base and main, and open draft
    // only. A branch race or no current main binding is a stop, not permission to delete or overwrite someone else's branch.
    return { ...plan, opening: { repository: REPO, base: 'main', expectedBaseSha: plan.baseSha,
        head: BRANCH, expectedHead: null, draft: true, title: 'docs(release): refresh candidate currency',
        body: `Uses the exact verified candidate \`${plan.baseSha}\` and immutable record \`${checked.fileName}\`. No deploy, runtime readback, journey proof, or release approval.` } };
}
