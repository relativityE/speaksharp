// GitHub Actions transport for the read-only weekly docs job. No GitHub write APIs are used.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { weeklyWindow, weeklyReleaseDocs } from './lib/weeklyReleaseDocs.mjs';

const REPO = 'relativityE/speaksharp';
const API = `repos/${REPO}`;
const ARTIFACT = 'production-release-receipt';
const MAX_HISTORY = 1000;
const MAX_ATTEMPTS = 100;
const fileName = 'production-release-receipt.json';
const finite = (x) => Number.isSafeInteger(x) && x > 0;
const read = (path, paginate = false) => JSON.parse(execFileSync('gh', [
    'api', '--method', 'GET', ...(paginate ? ['--paginate', '--slurp'] : []), path,
], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));

function readReceipt(artifactId) {
    if (!finite(artifactId)) return null;
    const temp = mkdtempSync(join(tmpdir(), 'weekly-release-receipt-'));
    const zip = join(temp, 'receipt.zip');
    try {
        const bytes = execFileSync('gh', ['api', '--method', 'GET', `${API}/actions/artifacts/${artifactId}/zip`],
            { timeout: 30_000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
        writeFileSync(zip, bytes);
        const entries = execFileSync('unzip', ['-Z1', zip], { timeout: 5_000, maxBuffer: 4096, encoding: 'utf8' });
        if (entries.trim() !== fileName) return null;
        return JSON.parse(execFileSync('unzip', ['-p', zip, fileName],
            { timeout: 5_000, maxBuffer: 4096, encoding: 'utf8' }));
    } catch { return null; }
    finally { rmSync(temp, { recursive: true, force: true }); }
}

async function observeRun(run) {
    if (!finite(run.id) || !finite(run.run_attempt)) throw Error('release-run-id-unverified');
    const pages = read(`${API}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`, true);
    if (!Array.isArray(pages) || !pages.length || pages.some((page) => !Array.isArray(page.jobs))) {
        throw Error('release-jobs-unreadable');
    }
    const jobs = pages.flatMap((page) => page.jobs);
    if (jobs.length !== pages[0].total_count || jobs.some((job) => job.run_id !== run.id || job.head_sha !== run.head_sha)
        || new Set(jobs.map((job) => job.id)).size !== jobs.length) throw Error('release-jobs-unreadable');
    const frontend = jobs.find((job) => job.name === 'release-frontend');
    if (frontend?.conclusion !== 'success') return { run, jobs, receipt: null };
    const receipts = read(`${API}/actions/runs/${run.id}/artifacts?name=${ARTIFACT}&per_page=100`, true)
        .flatMap((page) => page.artifacts)
        .filter((artifact) => artifact.name === ARTIFACT && artifact.expired === false
            && artifact.workflow_run?.id === run.id && artifact.workflow_run?.head_sha === run.head_sha
            && Date.parse(artifact.created_at) >= Date.parse(frontend.started_at)
            && Date.parse(artifact.created_at) <= Date.parse(frontend.completed_at));
    return { run, jobs, receipt: receipts.length === 1 ? readReceipt(receipts[0].id) : null };
}

export async function runWeekly(input, port = { read, observeRun }) {
    const window = weeklyWindow(input);
    const publishedName = `weekly-release-docs-${window.end.slice(0, 10)}`;
    const priorPages = port.read(`${API}/actions/artifacts?name=${publishedName}&per_page=100`, true);
    if (!Array.isArray(priorPages) || priorPages.some((page) => !Array.isArray(page.artifacts))) throw Error('weekly-publication-state-unreadable');
    for (const artifact of priorPages.flatMap((page) => page.artifacts)) {
        const priorId = artifact.workflow_run?.id;
        if (artifact.name !== publishedName || artifact.expired !== false || !finite(priorId)
            || artifact.workflow_run?.head_branch !== 'main') continue;
        const prior = port.read(`${API}/actions/runs/${priorId}`);
        if (prior.path === '.github/workflows/release-docs-draft.yml' && prior.head_branch === 'main'
            && prior.repository?.full_name === REPO && prior.head_repository?.full_name === REPO
            && prior.status === 'completed' && prior.conclusion === 'success') {
            return { state: 'NOOP', reason: 'week-already-published', ...window };
        }
    }
    const history = port.read(`${API}/compare/${input.baselineSha}...main`);
    if (history?.base_commit?.sha !== input.baselineSha || history.behind_by !== 0
        || !['ahead', 'identical'].includes(history.status)) throw Error('baseline-not-on-main');
    const filters = new URLSearchParams({ branch: 'main', event: 'workflow_dispatch', per_page: '100', created: `<=${window.end}` });
    const pages = port.read(`${API}/actions/workflows/production-release.yml/runs?${filters}`, true);
    if (!Array.isArray(pages) || !pages.length || pages[0].total_count >= MAX_HISTORY
        || pages.some((page) => !Array.isArray(page.workflow_runs))) throw Error('release-history-incomplete');
    const runs = pages.flatMap((page) => page.workflow_runs);
    if (runs.length !== pages[0].total_count || new Set(runs.map((run) => run.id)).size !== runs.length) {
        throw Error('release-history-incomplete');
    }
    // Skip already-terminal historical releases; queued/running jobs may still straddle a report boundary.
    const relevant = runs.filter((run) => !(run.status === 'completed' && Date.parse(run.updated_at) < Date.parse(window.start)));
    const observations = [];
    for (const run of relevant) {
        if (run.status !== 'completed') return { state: 'HOLD', reason: 'release-run-still-pending', ...window };
        if (!finite(run.id) || !finite(run.run_attempt) || run.run_attempt > MAX_ATTEMPTS) {
            throw Error('release-run-id-unverified');
        }
        // A rerun can skip the frontend or run only another job. The earlier deploy still counts.
        for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
            const candidate = attempt === run.run_attempt ? run
                : port.read(`${API}/actions/runs/${run.id}/attempts/${attempt}`);
            if (candidate?.id !== run.id || candidate.head_sha !== run.head_sha
                || candidate.run_attempt !== attempt || candidate.status !== 'completed') {
                throw Error('release-attempt-unverified');
            }
            observations.push(await port.observeRun(candidate));
        }
    }
    return weeklyReleaseDocs(input, observations);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const e = process.env;
        if (e.GITHUB_REPOSITORY !== REPO || e.GITHUB_REF !== 'refs/heads/main'
            || !e.GITHUB_OUTPUT || !e.GITHUB_STEP_SUMMARY || !e.RUNNER_TEMP
            || !/^[1-9][0-9]*$/.test(e.WEEKLY_WINDOW_INDEX ?? '')) throw Error('trusted-workflow-inputs-required');
        const result = await runWeekly({
            baselineSha: e.WEEKLY_BASELINE_SHA, baselineVerifiedAt: e.WEEKLY_BASELINE_VERIFIED_AT,
            windowIndex: Number(e.WEEKLY_WINDOW_INDEX), now: new Date().toISOString(),
        });
        if (result.state === 'PUBLISH') {
            writeFileSync(join(e.RUNNER_TEMP, 'weekly-release-docs.md'), result.markdown);
            appendFileSync(e.GITHUB_STEP_SUMMARY, result.markdown);
            appendFileSync(e.GITHUB_OUTPUT, `publish=true\nweek_end=${result.end.slice(0, 10)}\n`);
        } else {
            appendFileSync(e.GITHUB_OUTPUT, 'publish=false\n');
            appendFileSync(e.GITHUB_STEP_SUMMARY, `Weekly release docs: ${result.state} (${result.reason}). No delta published.\n`);
            if (result.state === 'HOLD') process.exitCode = 1;
        }
    } catch {
        // Failure details come from tools or records and must not be copied here.
        console.error('Weekly release docs could not verify the baseline or complete evidence window; nothing published.');
        process.exitCode = 1;
    }
}
