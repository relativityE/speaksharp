// Read-only weekly frontend release digest. Candidate CI and release approval are not display inputs.
const DAY = 86_400_000;
const SHA = /^[a-f0-9]{40}$/;
const REPO = 'relativityE/speaksharp';
const RUN_URL = `https://github.com/${REPO}/actions/runs/`;
const iso = (date) => new Date(date).toISOString();
const positive = (x) => Number.isSafeInteger(x) && x > 0;
const utc = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(x) ? Date.parse(x) : NaN;

export function weeklyWindow({ baselineSha, baselineVerifiedAt, windowIndex, now }) {
    if (!SHA.test(baselineSha ?? '') || !Number.isSafeInteger(windowIndex) || windowIndex < 1) {
        throw Error('verified-baseline-and-window-required');
    }
    const anchor = utc(baselineVerifiedAt);
    const clock = utc(now);
    const start = anchor + (windowIndex - 1) * 7 * DAY;
    const end = start + 7 * DAY;
    if (![anchor, clock, start, end].every(Number.isFinite) || clock < end || clock - end >= 7 * DAY) {
        throw Error('weekly-window-not-due-or-expired');
    }
    return { start: iso(start), end: iso(end) };
}

export function verifiedFrontendChange({ run, jobs, receipt }, { start, end }) {
    if (!run || !positive(run.id) || !positive(run.run_attempt) || run.path !== '.github/workflows/production-release.yml'
        || run.repository?.full_name !== REPO || run.head_repository?.full_name !== REPO
        || run.head_branch !== 'main' || run.event !== 'workflow_dispatch' || !SHA.test(run.head_sha)) {
        return { state: 'HOLD', reason: 'untrusted-release-run' };
    }
    // Jobs and receipt are read from this run's exact current attempt. Never infer a frontend from an Edge or settings run.
    if (!Array.isArray(jobs)) return { state: 'HOLD', reason: 'release-jobs-unreadable' };
    const frontend = jobs.filter((job) => job.name === 'release-frontend');
    if (frontend.length === 0 && run.run_attempt > 1) return { state: 'NOOP' };
    if (frontend.length !== 1) return { state: 'HOLD', reason: 'frontend-job-unreadable' };
    const [job] = frontend;
    if (job.conclusion === 'skipped') return { state: 'NOOP' };
    const at = utc(job.completed_at);
    if (!Number.isFinite(at)) return { state: 'HOLD', reason: 'frontend-completion-unreadable' };
    if (at < utc(start) || at >= utc(end)) return { state: 'NOOP' };
    if (run.status !== 'completed' || run.conclusion !== 'success' || job.status !== 'completed' || job.conclusion !== 'success') {
        return { state: 'HOLD', reason: 'frontend-deploy-not-successful' };
    }
    if (receipt?.allowed !== true || receipt.state !== 'SERVED' || receipt.releaseSha !== run.head_sha
        || Object.keys(receipt).sort().join(',') !== 'allowed,releaseSha,state') {
        return { state: 'HOLD', reason: 'served-receipt-unverified' };
    }
    return { state: 'VERIFIED', change: { at: iso(at), sha: run.head_sha, runId: run.id, attempt: run.run_attempt } };
}

export function weeklyReleaseDocs(input, observedRuns) {
    const window = weeklyWindow(input);
    if (!Array.isArray(observedRuns)) return { state: 'HOLD', reason: 'release-history-unreadable', ...window };
    const observations = observedRuns.map((run) => verifiedFrontendChange(run, window));
    const hold = observations.find((result) => result.state === 'HOLD');
    if (hold) return { ...hold, ...window };
    const changes = observations.filter((entry) => entry.state === 'VERIFIED').map((entry) => entry.change)
        .sort((a, b) => a.at.localeCompare(b.at) || a.runId - b.runId || a.attempt - b.attempt);
    if (!changes.length) return { state: 'NOOP', reason: 'no-verified-frontend-changes', ...window };
    return {
        state: 'PUBLISH',
        ...window,
        markdown: `# Weekly release changes\n\nWindow (UTC): ${window.start} to ${window.end} (exclusive).\n\n`
            + changes.map(({ at, sha, runId, attempt }) => `- ${at}: frontend served \`${sha.slice(0, 8)}\` ([verified deployment, attempt ${attempt}](${RUN_URL}${runId})).`).join('\n')
            + '\n\nFrontend identity only. Edge, schema, settings and product acceptance are not evaluated by this digest.\n',
    };
}
