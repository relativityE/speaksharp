import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUIRED_RELEASE_JOBS, authorizeProductionRelease, qualifyExactMain } from '../../scripts/production-release-policy.mjs';
import { generateReleaseRecord, markdownReleaseRecord, recordTrigger } from '../../scripts/lib/releaseDocumentationRecord.mjs';
import { renderResult, runReleaseRecord } from '../../scripts/production-release-record.mjs';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const date = () => new Date('2026-12-07T18:38:01Z');
const trigger = { eventName: 'workflow_run', ref: 'refs/heads/main', repository: 'relativityE/speaksharp', expectedSha: sha };
const run = (id, result = 'success', head = sha) => ({
    id, head_sha: head, head_branch: 'main', event: 'push', run_attempt: 2,
    status: 'completed', conclusion: result,
});
const cleanJobs = REQUIRED_RELEASE_JOBS.map(name => ({ name, status: 'completed', conclusion: 'success' }));
function fixture({ runs = [run(100)], jobs = cleanJobs, main = [sha, sha], served = sha } = {}) {
    const calls = [];
    const markers = [...main];
    return {
        calls, now: date,
        readGithub: async path => {
            calls.push(path);
            if (path.endsWith('/git/ref/heads/main')) return { object: { sha: markers.shift() } };
            if (path.includes('/actions/workflows/ci.yml/runs?')) return { workflow_runs: runs };
            if (path.includes('/actions/runs/100/attempts/2/jobs?')) return { jobs };
            throw new Error('unexpected path');
        },
        fetchFrontend: async () => {
            calls.push('frontend');
            return new globalThis.Response('<script>window.__APP_RELEASE__ = "' + served + '"</script>');
        },
    };
}
const ciUrl = 'https://github.com/relativityE/speaksharp/actions/runs/100/attempts/2';

test('qualified exact main push creates a candidate record, not proof of deployment or GO', async () => {
    const dep = fixture();
    const r = await generateReleaseRecord({ trigger, operation: 'frontend', phase: 'candidate' }, dep);
    assert.equal(r.state, 'CANDIDATE');
    assert.deepEqual(r.record.ci, { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 100, attempt: 2, url: ciUrl });
    assert.equal(r.record.releaseSha, sha);
    assert.equal(r.record.production.frontend.state, 'UNVERIFIED');
    assert.equal(r.record.production.schema.state, 'UNVERIFIED');
    assert.equal(r.record.acceptance, 'NOT_EVALUATED');
    assert.equal(dep.calls.includes('frontend'), false);
    const markdown = markdownReleaseRecord(r.record);
    assert.match(markdown, /State: CANDIDATE\n/);
    assert.match(markdown, /NOT_EVALUATED/);
    // Every stated fact links to the receipt it was read from.
    assert.ok(markdown.includes(`[run 100, attempt 2](${ciUrl})`));
    assert.ok(markdown.includes(`(https://github.com/relativityE/speaksharp/commit/${sha})`));
});

test('a manual main dispatch and a finished main workflow_run are the only accepted triggers', async () => {
    for (const eventName of ['workflow_run', 'workflow_dispatch']) {
        const r = await generateReleaseRecord({ trigger: { ...trigger, eventName }, operation: 'frontend', phase: 'candidate' }, fixture());
        assert.equal(r.state, 'CANDIDATE');
    }
});

test('the record uses the release policy\'s own exact-main qualification, unchanged', async () => {
    const front = fixture();
    const edge = fixture();
    const a = await generateReleaseRecord({ trigger, operation: 'frontend', phase: 'candidate' }, front);
    const b = await generateReleaseRecord({ trigger, operation: 'edge-functions', phase: 'candidate' }, edge);
    assert.equal(a.state, 'CANDIDATE');
    assert.equal(b.state, 'CANDIDATE');
    assert.deepEqual(front.calls, edge.calls);
    assert.deepEqual(a.record.ci, b.record.ci);
    assert.equal(b.record.production.edge.state, 'UNVERIFIED');
    // Parity: the production release gate still runs the same reads and reaches the same verdict.
    const gate = fixture();
    const release = await authorizeProductionRelease({
        deployProduction: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main',
        repository: 'relativityE/speaksharp', expectedSha: sha, resolvedSha: sha,
    }, gate.readGithub);
    assert.deepEqual(release, { allowed: true, state: 'QUALIFIED', releaseSha: sha, ciRunId: 100, ciAttempt: 2 });
    assert.deepEqual(gate.calls, front.calls);
});

test('the release gate keeps its own intent check: a record trigger cannot authorize a release', async () => {
    for (const input of [
        { deployProduction: true, eventName: 'workflow_run', ref: 'refs/heads/main', repository: 'relativityE/speaksharp', expectedSha: sha, resolvedSha: sha },
        { deployProduction: false, eventName: 'workflow_dispatch', ref: 'refs/heads/main', repository: 'relativityE/speaksharp', expectedSha: sha, resolvedSha: sha },
        { deployProduction: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main', repository: 'relativityE/speaksharp', expectedSha: sha, resolvedSha: other },
    ]) {
        const dep = fixture();
        assert.equal((await authorizeProductionRelease(input, dep.readGithub)).allowed, false);
        assert.equal(dep.calls.length, 0);
    }
});

test('a malformed SHA holds in qualifyExactMain before any read', async () => {
    for (const bad of [undefined, '', 'A'.repeat(40), sha.slice(1), sha + 'a']) {
        const dep = fixture();
        assert.deepEqual(await qualifyExactMain(bad, dep.readGithub), { allowed: false, state: 'HOLD' });
        assert.equal(dep.calls.length, 0);
    }
});

test('unsupported operation, wrong event, ref, repository or SHA cannot read GitHub or production', async () => {
    for (const [t, operation] of [
        [trigger, 'migrations'],
        [{ ...trigger, eventName: 'pull_request' }, 'frontend'],
        [{ ...trigger, eventName: 'pull_request_target' }, 'frontend'],
        [{ ...trigger, eventName: 'push' }, 'frontend'],
        [{ ...trigger, ref: 'refs/heads/other' }, 'edge-functions'],
        [{ ...trigger, repository: 'someone/speaksharp' }, 'frontend'],
        [{ ...trigger, expectedSha: 'main' }, 'frontend'],
        [undefined, 'frontend'],
    ]) {
        const dep = fixture();
        assert.deepEqual(await generateReleaseRecord({ trigger: t, operation, phase: 'candidate' }, dep), { state: 'HOLD', record: null });
        assert.equal(dep.calls.length, 0);
    }
});

test('wrong head, missing job, newer failed run, moving main or a stale SHA hold without a record', async () => {
    for (const [dep, t] of [
        [fixture({ runs: [run(100, 'success', other)] }), trigger],
        [fixture({ jobs: cleanJobs.slice(1) }), trigger],
        [fixture({ runs: [run(100), run(101, 'failure')] }), trigger],
        [fixture({ main: [sha, other] }), trigger],
        [fixture({ runs: [] }), trigger],
        // The workflow's own control: a real earlier commit that is not main's tip.
        [fixture({ main: [other, other] }), trigger],
    ]) {
        assert.deepEqual(await generateReleaseRecord({ trigger: t, operation: 'frontend', phase: 'candidate' }, dep), { state: 'HOLD', record: null });
        assert.equal(dep.calls.includes('frontend'), false);
    }
});

test('frontend postflight verifies only the served identity, names where it read it, and keeps the rest unverified', async () => {
    const dep = fixture();
    const r = await generateReleaseRecord({ trigger, operation: 'frontend', phase: 'live' }, dep);
    assert.equal(r.state, 'VERIFIED_LIVE');
    assert.deepEqual(r.record.production.frontend, { state: 'VERIFIED', sha, source: 'https://speaksharp-public.vercel.app' });
    for (const field of ['edge', 'schema', 'settings']) {
        assert.deepEqual(r.record.production[field], { state: 'UNVERIFIED' });
    }
    const markdown = markdownReleaseRecord(r.record);
    assert.match(markdown, /edge: UNVERIFIED/);
    assert.match(markdown, /frontend: VERIFIED `a{40}` \(read from https:\/\/speaksharp-public\.vercel\.app\)/);
    assert.equal(r.record.acceptance, 'NOT_EVALUATED');
});

test('wrong served SHA and trying to infer Edge from a frontend check fail closed', async () => {
    const wrong = fixture({ served: other });
    const edge = fixture();
    assert.deepEqual(await generateReleaseRecord({ trigger, operation: 'frontend', phase: 'live' }, wrong), { state: 'HOLD', record: null });
    assert.deepEqual(await generateReleaseRecord({ trigger, operation: 'edge-functions', phase: 'live' }, edge), { state: 'HOLD', record: null });
    assert.equal(edge.calls.length, 0);
});

const workflowEnv = {
    GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'relativityE/speaksharp',
    EXPECTED_HEAD_SHA: sha, GITHUB_SHA: other, OPERATION: 'frontend',
};

test('the trigger is read from the workflow environment and ignores deploy intent', () => {
    assert.deepEqual(recordTrigger({ ...workflowEnv, DEPLOY_PRODUCTION: 'true' }), trigger);
});

test('CLI emits candidate JSON and live Markdown from the same trusted readers', async () => {
    const candidate = await runReleaseRecord(['--phase=candidate', '--format=json'], workflowEnv, fixture());
    assert.equal(candidate.exitCode, 0);
    assert.equal(JSON.parse(candidate.output).record.state, 'CANDIDATE');
    const live = await runReleaseRecord(['--phase=live', '--format=markdown'], workflowEnv, fixture());
    assert.equal(live.exitCode, 0);
    assert.match(live.output, /VERIFIED_LIVE/);
    assert.match(live.output, /MVP acceptance: NOT_EVALUATED/);
});

test('CLI has no receipt input or authorization outputs; HOLD exits 1 and renders as HOLD', async () => {
    const dep = fixture();
    const wrong = await runReleaseRecord(['--phase=candidate', '--receipt=forged.json'], workflowEnv, dep);
    assert.equal(wrong.exitCode, 2);
    assert.equal(dep.calls.length, 0);
    const failed = await runReleaseRecord(['--phase=candidate'], workflowEnv, fixture({ runs: [] }));
    assert.equal(failed.exitCode, 1);
    assert.deepEqual(JSON.parse(failed.output), { state: 'HOLD', record: null });
    const heldMarkdown = await runReleaseRecord(['--phase=candidate', '--format=markdown'], workflowEnv, fixture({ runs: [] }));
    assert.equal(heldMarkdown.exitCode, 1);
    assert.match(heldMarkdown.output, /State: HOLD\. .*nothing was recorded as verified/);
    assert.doesNotMatch(heldMarkdown.output, /VERIFIED_LIVE|CANDIDATE/);
});

test('--render prints only a result this script produced; anything else is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-record-'));
    const write = (name, value) => { const p = join(dir, name); writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
    const produced = JSON.parse((await runReleaseRecord(['--phase=candidate'], workflowEnv, fixture())).output);
    const ok = await runReleaseRecord(['--render=' + write('ok.json', produced)], {}, fixture());
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.output, markdownReleaseRecord(produced.record));
    const held = await runReleaseRecord(['--render=' + write('held.json', { state: 'HOLD', record: null })], {}, fixture());
    assert.equal(held.exitCode, 0);
    assert.match(held.output, /State: HOLD/);
    for (const bad of [
        write('mismatch.json', { ...produced, state: 'VERIFIED_LIVE' }),
        write('empty.json', {}),
        write('garbage.json', 'not json'),
        join(dir, 'missing.json'),
    ]) {
        assert.equal((await runReleaseRecord(['--render=' + bad], {}, fixture())).exitCode, 2);
    }
    assert.throws(() => renderResult({ state: 'CANDIDATE', record: null }));
});
