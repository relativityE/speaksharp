// @vitest-environment node
// Was a node:test file (.test.mjs) that no CI step ran: vitest collects only .test.{js,ts} and the CI node --test
// steps list their files explicitly. As a vitest file it now runs in every unit shard selection.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUIRED_RELEASE_JOBS, authorizeProductionRelease, qualifyExactMain } from '../../scripts/production-release-policy.mjs';
import {
    HOLD_REASONS, generateReleaseRecord, markdownReleaseRecord, recordTrigger, releaseRecordControls,
} from '../../scripts/lib/releaseDocumentationRecord.mjs';
import { validateReleaseRecordFile } from '../../scripts/lib/releaseRecordFile.mjs';
import { PROVEN_THROUGH } from '../../scripts/lib/fullRelease.mjs';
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
const allSuccess = REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'success' }));
// A HOLD that stops before the jobs are read still lists every required job, as `unread` (not missing, not failed).
const allUnread = REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'unread' }));
// `main` lists the SHAs main's tip returns, one per read; the last value repeats for any later read.
function fixture({ runs = [run(100)], jobs = cleanJobs, main = [sha], served = sha } = {}) {
    const calls = [];
    const markers = [...main];
    return {
        calls, now: date,
        readGithub: async path => {
            calls.push(path);
            if (path.includes('/deployments?environment=production-frontend')) return [{ id: PROVEN_THROUGH }];
            if (path.endsWith('/git/ref/heads/main')) return { object: { sha: markers.length > 1 ? markers.shift() : markers[0] } };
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
const ci = { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 100, attempt: 2 };
const generate = (dep, operation = 'frontend', phase = 'candidate', t = trigger) =>
    generateReleaseRecord({ trigger: t, operation, phase }, dep);

test('qualified exact main push creates a complete candidate record, not proof of deployment or GO', async () => {
    const dep = fixture();
    const r = await generate(dep);
    assert.equal(r.state, 'CANDIDATE');
    assert.deepEqual(r.record, {
        schemaVersion: 2, state: 'CANDIDATE', phase: 'candidate', operation: 'frontend', releaseSha: sha,
        observedAt: '2026-12-07T18:38:01.000Z', ci, requiredJobs: allSuccess,
        production: { frontend: { state: 'UNVERIFIED' }, edge: { state: 'UNVERIFIED' },
            schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } },
        acceptance: 'NOT_EVALUATED',
    });
    assert.equal(dep.calls.includes('frontend'), false);
    // Sanitized: no URL is stored as evidence; the saved record must stand without the expiring run.
    assert.doesNotMatch(JSON.stringify(r.record), /https?:/);
    const markdown = markdownReleaseRecord(r.record);
    assert.match(markdown, /State: CANDIDATE\n/);
    assert.match(markdown, new RegExp(`Required jobs: ${REQUIRED_RELEASE_JOBS.length}/${REQUIRED_RELEASE_JOBS.length} success\n`));
    assert.ok(markdown.includes(`[run 100, attempt 2](${ciUrl})`));
    assert.ok(markdown.includes(`(https://github.com/relativityE/speaksharp/commit/${sha})`));
});

test('a manual main dispatch and a finished main workflow_run are the only accepted triggers', async () => {
    for (const eventName of ['workflow_run', 'workflow_dispatch']) {
        assert.equal((await generate(fixture(), 'frontend', 'candidate', { ...trigger, eventName })).state, 'CANDIDATE');
    }
});

test('the record uses the release policy\'s own exact-main qualification, unchanged', async () => {
    const front = fixture();
    const edge = fixture();
    const a = await generate(front);
    const b = await generate(edge, 'edge-functions');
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
    // Only the gate also asks, first, whether an earlier frontend upload is still unproven.
    assert.match(gate.calls[0], /\/deployments\?environment=production-frontend&per_page=100&page=1$/);
    assert.deepEqual(gate.calls.slice(1), front.calls);
});

test('the observer only watches: qualifyExactMain returns the same verdict with or without it', async () => {
    for (const options of [{}, { jobs: cleanJobs.slice(1) }, { runs: [] }, { main: [other] }, { main: [sha, other] }]) {
        const seen = [];
        const watched = await qualifyExactMain(sha, fixture(options).readGithub, (event) => seen.push(event));
        assert.deepEqual(watched, await qualifyExactMain(sha, fixture(options).readGithub));
        assert.ok(seen.length > 0);
    }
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

test('unsupported operation, wrong event, ref, repository or SHA hold with a reason and read nothing', async () => {
    for (const [t, operation, reason] of [
        [trigger, 'migrations', 'operation_or_phase_invalid'],
        [{ ...trigger, eventName: 'pull_request' }, 'frontend', 'trigger_invalid'],
        [{ ...trigger, eventName: 'pull_request_target' }, 'frontend', 'trigger_invalid'],
        [{ ...trigger, eventName: 'push' }, 'frontend', 'trigger_invalid'],
        [{ ...trigger, ref: 'refs/heads/other' }, 'edge-functions', 'trigger_invalid'],
        [{ ...trigger, repository: 'someone/speaksharp' }, 'frontend', 'trigger_invalid'],
        [{ ...trigger, expectedSha: 'main' }, 'frontend', 'trigger_invalid'],
        [undefined, 'frontend', 'trigger_invalid'],
    ]) {
        const dep = fixture();
        const r = await generateReleaseRecord({ trigger: t, operation, phase: 'candidate' }, dep);
        assert.equal(r.state, 'HOLD');
        assert.equal(r.record.state, 'HOLD');
        assert.equal(r.record.reason, reason);
        assert.equal(r.record.ci, null);
        assert.deepEqual(r.record.requiredJobs, allUnread);
        assert.equal(dep.calls.length, 0);
    }
});

test('wrong head, missing job, newer failed run, moving main or a stale SHA hold with the evidence read so far', async () => {
    const failedJob = cleanJobs.map(job => job.name === 'build' ? { ...job, conclusion: 'failure' } : job);
    for (const [options, reason, withCi, jobs] of [
        [{ runs: [run(100, 'success', other)] }, 'ci_run_not_green', false],
        [{ jobs: cleanJobs.slice(1) }, 'required_job_not_passed', true,
            allSuccess.map(job => job.name === 'build' ? { name: 'build', conclusion: 'missing' } : job)],
        [{ jobs: failedJob }, 'required_job_not_passed', true,
            allSuccess.map(job => job.name === 'build' ? { name: 'build', conclusion: 'failure' } : job)],
        [{ runs: [run(100), run(101, 'failure')] }, 'ci_run_not_green', false],
        [{ main: [sha, other] }, 'main_moved_during_read', true, allSuccess],
        [{ runs: [] }, 'ci_run_not_green', false],
        // The workflow's own control: a real earlier commit that is not main's tip.
        [{ main: [other] }, 'main_not_at_sha', false],
    ]) {
        const dep = fixture(options);
        const r = await generate(dep);
        assert.equal(r.state, 'HOLD');
        assert.equal(r.record.reason, reason);
        assert.deepEqual(r.record.ci, withCi ? ci : null);
        assert.deepEqual(r.record.requiredJobs, jobs ?? allUnread);
        assert.equal(dep.calls.includes('frontend'), false);
    }
});

test('an unreadable GitHub response holds as ci_unreadable', async () => {
    const dep = fixture();
    dep.readGithub = async () => { throw new Error('network'); };
    assert.equal((await generate(dep)).record.reason, 'ci_unreadable');
});

test('frontend postflight verifies only the served identity, names where it read it, and keeps the rest unverified', async () => {
    const r = await generate(fixture(), 'frontend', 'live');
    assert.equal(r.state, 'VERIFIED_LIVE');
    assert.deepEqual(r.record.production.frontend, { state: 'VERIFIED', sha, source: 'https://speaksharp-public.vercel.app' });
    for (const field of ['edge', 'schema', 'settings']) assert.deepEqual(r.record.production[field], { state: 'UNVERIFIED' });
    const markdown = markdownReleaseRecord(r.record);
    assert.match(markdown, /edge: UNVERIFIED/);
    assert.match(markdown, /frontend: VERIFIED `a{40}` \(read from https:\/\/speaksharp-public\.vercel\.app\)/);
    assert.equal(r.record.acceptance, 'NOT_EVALUATED');
});

test('wrong served SHA and trying to infer Edge from a frontend check fail closed', async () => {
    const wrong = await generate(fixture({ served: other }), 'frontend', 'live');
    assert.equal(wrong.record.reason, 'served_not_verified');
    assert.equal(wrong.record.production.frontend.state, 'UNVERIFIED');
    const edgeDep = fixture();
    const edge = await generate(edgeDep, 'edge-functions', 'live');
    assert.equal(edge.record.reason, 'edge_needs_own_receipt');
    assert.equal(edgeDep.calls.length, 0);
});

test('every HOLD reason the generator can emit is a known reason', async () => {
    const reasons = new Set([
        'operation_or_phase_invalid', 'trigger_invalid', 'edge_needs_own_receipt', 'main_not_at_sha', 'ci_run_not_green',
        'ci_unreadable', 'required_job_not_passed', 'main_moved_during_read', 'served_not_verified', 'sha_invalid',
    ]);
    assert.deepEqual(new Set(HOLD_REASONS), reasons);
});

test('the safety checks hold a stale SHA and an Edge live record without an Edge receipt', async () => {
    const controls = await releaseRecordControls({ trigger, staleSha: other }, fixture());
    assert.deepEqual(controls, { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' });
    // Negative control: if main's tip were the "stale" SHA, the check would not hold, and the record says so.
    const broken = await releaseRecordControls({ trigger, staleSha: sha }, fixture());
    assert.equal(broken.staleSha, 'NOT_HELD');
    // Observed, never synthesized: if GitHub can't be read the stale check is UNVERIFIED, not HELD.
    const unreadable = { ...fixture(), readGithub: async () => { throw new Error('offline'); } };
    assert.deepEqual(await releaseRecordControls({ trigger, staleSha: other }, unreadable), { staleSha: 'UNVERIFIED', edgeWithoutReceipt: 'HELD' });
});

const workflowEnv = {
    GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'relativityE/speaksharp',
    EXPECTED_HEAD_SHA: sha, GITHUB_SHA: other, OPERATION: 'frontend', CONTROL_STALE_SHA: other,
    GITHUB_RUN_ID: '900', GITHUB_RUN_ATTEMPT: '2',
};

test('the trigger is read from the workflow environment and ignores deploy intent', () => {
    assert.deepEqual(recordTrigger({ ...workflowEnv, DEPLOY_PRODUCTION: 'true' }), trigger);
});

test('CLI with --with-controls writes a record the saved-record validator accepts, CANDIDATE and HOLD alike', async () => {
    const candidate = await runReleaseRecord(['--phase=candidate', '--format=json', '--with-controls'], workflowEnv, fixture());
    assert.equal(candidate.exitCode, 0);
    const produced = JSON.parse(candidate.output);
    assert.deepEqual(produced.record.controls, { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' });
    assert.deepEqual(produced.record.recordRun, { workflow: 'release-record.yml', runId: 900, attempt: 2 });
    assert.equal(validateReleaseRecordFile(candidate.output).fileName, `${sha}-candidate-run900-2.json`);
    assert.deepEqual(validateReleaseRecordFile(candidate.output).errors, []);
    const held = await runReleaseRecord(['--phase=candidate', '--with-controls'], workflowEnv, fixture({ runs: [] }));
    assert.equal(held.exitCode, 1);
    const holdRecord = validateReleaseRecordFile(held.output);
    assert.deepEqual(holdRecord.errors, []);
    assert.equal(holdRecord.fileName, `${sha}-candidate-hold-run900-2.json`);
    const live = await runReleaseRecord(['--phase=live', '--format=markdown', '--with-controls'], workflowEnv, fixture());
    assert.equal(live.exitCode, 0);
    assert.match(live.output, /VERIFIED_LIVE/);
    assert.match(live.output, /Safety checks: stale SHA HELD; Edge live without an Edge receipt HELD/);
});

test('CLI exits 3 when a safety check is not held, and refuses controls without a valid stale SHA', async () => {
    const notHeld = await runReleaseRecord(['--phase=candidate', '--with-controls'], { ...workflowEnv, CONTROL_STALE_SHA: sha }, fixture());
    assert.equal(notHeld.exitCode, 3);
    assert.equal(JSON.parse(notHeld.output).record.controls.staleSha, 'NOT_HELD');
    assert.notDeepEqual(validateReleaseRecordFile(notHeld.output).errors, []);
    for (const bad of [{ CONTROL_STALE_SHA: undefined }, { CONTROL_STALE_SHA: 'HEAD^' }, { CONTROL_STALE_SHA: sha.slice(1) },
        { GITHUB_RUN_ID: undefined }, { GITHUB_RUN_ID: '0' }, { GITHUB_RUN_ID: '1e3' }, { GITHUB_RUN_ATTEMPT: '' }, { GITHUB_RUN_ATTEMPT: '-1' }]) {
        const dep = fixture();
        const r = await runReleaseRecord(['--phase=candidate', '--with-controls'], { ...workflowEnv, ...bad }, dep);
        assert.equal(r.exitCode, 2);
        assert.equal(dep.calls.length, 0);
    }
    // A HOLD whose stale check could not be read is still a valid, saveable record; the workflow then fails the job.
    const offline = { ...fixture(), readGithub: async () => { throw new Error('offline'); } };
    const unverified = await runReleaseRecord(['--phase=candidate', '--with-controls'], workflowEnv, offline);
    assert.equal(unverified.exitCode, 3);
    assert.equal(JSON.parse(unverified.output).record.controls.staleSha, 'UNVERIFIED');
    assert.deepEqual(validateReleaseRecordFile(unverified.output).errors, []);
    assert.match(renderResult(JSON.parse(unverified.output)), /Required jobs: not read/);
});

test('CLI has no receipt input or authorization outputs; HOLD exits 1 and renders as HOLD with its reason', async () => {
    const dep = fixture();
    for (const args of [['--phase=candidate', '--receipt=forged.json'], ['--phase=candidate', '--phase=live'], ['--with-controls']]) {
        assert.equal((await runReleaseRecord(args, workflowEnv, dep)).exitCode, 2);
    }
    assert.equal(dep.calls.length, 0);
    const heldMarkdown = await runReleaseRecord(['--phase=candidate', '--format=markdown'], workflowEnv, fixture({ runs: [] }));
    assert.equal(heldMarkdown.exitCode, 1);
    assert.match(heldMarkdown.output, /State: HOLD \(ci_run_not_green\): nothing was recorded as verified/);
    assert.doesNotMatch(heldMarkdown.output, /VERIFIED_LIVE|CANDIDATE/);
});

test('--render prints only a result this script produced; anything else is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'release-record-'));
    const write = (name, value) => { const p = join(dir, name); writeFileSync(p, typeof value === 'string' ? value : JSON.stringify(value)); return p; };
    const produced = JSON.parse((await runReleaseRecord(['--phase=candidate'], workflowEnv, fixture())).output);
    const ok = await runReleaseRecord(['--render=' + write('ok.json', produced)], {}, fixture());
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.output, markdownReleaseRecord(produced.record));
    const heldResult = JSON.parse((await runReleaseRecord(['--phase=candidate'], workflowEnv, fixture({ runs: [] }))).output);
    const held = await runReleaseRecord(['--render=' + write('held.json', heldResult)], {}, fixture());
    assert.equal(held.exitCode, 0);
    assert.match(held.output, /State: HOLD/);
    for (const bad of [
        write('mismatch.json', { ...produced, state: 'VERIFIED_LIVE' }),
        write('legacy-null.json', { state: 'HOLD', record: null }),
        write('empty.json', {}),
        write('garbage.json', 'not json'),
        join(dir, 'missing.json'),
    ]) {
        assert.equal((await runReleaseRecord(['--render=' + bad], {}, fixture())).exitCode, 2);
    }
    assert.throws(() => renderResult({ state: 'CANDIDATE', record: null }));
});
