import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { weeklyReleaseDocs, weeklyWindow } from '../../scripts/lib/weeklyReleaseDocs.mjs';

const repo = { full_name: 'relativityE/speaksharp' };
const sha = 'a'.repeat(40), other = 'b'.repeat(40);
const input = { baselineSha: other, baselineVerifiedAt: '2026-12-01T12:00:00Z',
    windowIndex: 1, now: '2026-12-08T12:00:00Z' };
function fixture({ id = 123, commit = sha, at = '2026-12-06T17:11:10Z', result = 'success', receiptSha = commit, status = result } = {}) {
    return {
        run: { id, run_attempt: 1, path: '.github/workflows/production-release.yml',
            repository: repo, head_repository: repo, head_branch: 'main', event: 'workflow_dispatch',
            head_sha: commit, conclusion: result, status: 'completed' },
        jobs: [{ name: 'release-frontend', conclusion: status, status: 'completed', completed_at: at }],
        receipt: { allowed: true, state: 'SERVED', releaseSha: receiptSha },
    };
}
test('starts no earlier than seven days after a verified baseline', () => {
    assert.throws(() => weeklyWindow({ ...input, now: '2026-12-08T11:59:59Z' }), /not-due/);
    assert.throws(() => weeklyWindow({ ...input, baselineSha: '' }), /baseline/);
    assert.equal(weeklyWindow(input).end, '2026-12-08T12:00:00.000Z');
});
test('advances by a whole week without overlapping the prior window', () => {
    assert.deepEqual(weeklyWindow({ ...input, windowIndex: 2, now: '2026-12-15T12:04:00Z' }),
        { start: '2026-12-08T12:00:00.000Z', end: '2026-12-15T12:00:00.000Z' });
    assert.throws(() => weeklyWindow({ ...input, now: '2026-12-15T12:00:00Z' }), /expired/);
});
test('skips empty weeks, releases outside the exact interval and non-frontend operations', () => {
    assert.equal(weeklyReleaseDocs(input, []).state, 'NOOP');
    const unrelated = [fixture({ at: '2026-12-08T12:00:00Z' }), fixture({ status: 'skipped' })];
    assert.equal(weeklyReleaseDocs(input, unrelated).state, 'NOOP');
});
test('renders only verified frontend release identities, in chronological order', () => {
    const a = fixture(), b = fixture({ id: 124, commit: other, at: '2026-12-01T12:00:00Z' });
    const result = weeklyReleaseDocs(input, [a, b]);
    assert.equal(result.state, 'PUBLISH');
    assert.ok(result.markdown.indexOf('/124') < result.markdown.indexOf('/123'));
    assert.match(result.markdown, /product acceptance are not evaluated/);
    assert.doesNotMatch(result.markdown, /\ba{40}\b/);
});
test('a failed, missing, conflicting or unverifiable release cannot be published as live', () => {
    for (const candidate of [
        fixture({ receiptSha: other }), fixture({ result: 'failure' }),
        { ...fixture(), receipt: null }, { ...fixture(), jobs: [] },
        { ...fixture(), receipt: { ...fixture().receipt, surprise: 'unapproved text' } },
    ]) assert.equal(weeklyReleaseDocs(input, [fixture(), candidate]).state, 'HOLD');
});
test('rejects a fork, PR/test workflow, and a branch other than main', () => {
    for (const runPatch of [{ head_branch: 'feature' }, { event: 'pull_request' }, { path: '.github/workflows/ci.yml' }, { head_repository: { full_name: 'other/speaksharp' } }]) {
        const a = fixture();
        assert.equal(weeklyReleaseDocs(input, [{ ...a, run: { ...a.run, ...runPatch } }]).state, 'HOLD');
    }
});

const { runWeekly } = await import('../../scripts/weekly-release-docs.mjs');
function io({ runs = [], count = runs.length, artifact = null, history = 'ahead' } = {}) {
    return {
        read(path) {
            if (path.includes('/actions/artifacts?name=weekly-release-docs-')) return [{ artifacts: artifact ? [artifact] : [] }];
            if (path.endsWith('/actions/runs/888')) return { path: '.github/workflows/release-docs-draft.yml',
                head_branch: 'main', repository: repo, head_repository: repo, status: 'completed', conclusion: 'success' };
            if (path.includes('/compare/')) return { status: history, base_commit: { sha: other }, behind_by: 0 };
            if (path.includes('/production-release.yml/runs?')) return [{ total_count: count, workflow_runs: runs }];
            throw Error(path);
        },
        async observeRun(run) { return { ...fixture(), run }; },
    };
}
test('transport skips a week that already has a trusted published artifact', async () => {
    const artifact = { name: 'weekly-release-docs-2026-12-08', expired: false, workflow_run: { id: 888, head_branch: 'main' } };
    assert.equal((await runWeekly(input, io({ artifact }))).reason, 'week-already-published');
});
test('transport fails closed on a foreign baseline and incomplete or still-pending history', async () => {
    await assert.rejects(runWeekly(input, io({ history: 'diverged' })), /baseline-not/);
    await assert.rejects(runWeekly(input, io({ count: 1 })), /history-incomplete/);
    const runs = [{ ...fixture().run, status: 'in_progress', updated_at: '2026-12-06T17:11:10Z' }];
    assert.equal((await runWeekly(input, io({ runs }))).reason, 'release-run-still-pending');
});
test('a finished real-shape frontend receipt produces a dry-run weekly report', async () => {
    const runs = [{ ...fixture().run, updated_at: '2026-12-06T17:11:40Z' }];
    assert.equal((await runWeekly(input, io({ runs }))).state, 'PUBLISH');
});

function rerunPort({ priorReceipt = fixture().receipt, priorSha = sha } = {}) {
    const original = { ...fixture().run, head_sha: priorSha };
    const latest = { ...fixture().run, run_attempt: 2, updated_at: '2026-12-07T17:11:40Z' };
    const port = io({ runs: [latest] });
    const read = port.read;
    port.read = (path) => path.endsWith('/actions/runs/123/attempts/1') ? original : read(path);
    port.observeRun = async (run) => ({ ...fixture({ status: run.run_attempt === 1 ? 'success' : 'skipped' }),
        run, receipt: run.run_attempt === 1 ? priorReceipt : null });
    return port;
}
test('a later skipped frontend attempt does not erase a verified earlier release', async () => {
    const result = await runWeekly(input, rerunPort());
    assert.equal(result.state, 'PUBLISH');
    assert.match(result.markdown, /attempt 1/);
});
test('an earlier attempt without a receipt is not silently ignored', async () => {
    assert.equal((await runWeekly(input, rerunPort({ priorReceipt: null }))).reason, 'served-receipt-unverified');
});
test('an earlier attempt must bind to the same run and commit', async () => {
    await assert.rejects(runWeekly(input, rerunPort({ priorSha: other })), /release-attempt-unverified/);
});
test('a targeted rerun with no frontend job still reports the earlier served build', async () => {
    const port = rerunPort();
    const observe = port.observeRun;
    port.observeRun = async (run) => run.run_attempt === 2 ? { run, jobs: [], receipt: null } : observe(run);
    assert.equal((await runWeekly(input, port)).state, 'PUBLISH');
});
