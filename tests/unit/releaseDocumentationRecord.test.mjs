import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';
import { generateReleaseRecord, markdownReleaseRecord } from '../../scripts/lib/releaseDocumentationRecord.mjs';
import { runReleaseRecordShadow } from '../../scripts/production-release-record.mjs';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const date = () => new Date('2026-12-07T18:38:01Z');
const intent = {
    deployProduction: true, eventName: 'workflow_dispatch', ref: 'refs/heads/main',
    repository: 'relativityE/speaksharp', expectedSha: sha, resolvedSha: sha,
};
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

test('qualified exact main push creates a candidate record, not proof of deployment or GO', async () => {
    const dep = fixture();
    const r = await generateReleaseRecord({ intent, operation: 'frontend', phase: 'candidate' }, dep);
    assert.equal(r.state, 'CANDIDATE');
    assert.deepEqual(r.record.ci, { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 100, attempt: 2 });
    assert.equal(r.record.releaseSha, sha);
    assert.equal(r.record.production.frontend.state, 'UNVERIFIED');
    assert.equal(r.record.production.schema.state, 'UNVERIFIED');
    assert.equal(r.record.acceptance, 'NOT_EVALUATED');
    assert.equal(dep.calls.includes('frontend'), false);
    assert.match(markdownReleaseRecord(r.record), /CANDIDATE.*\n/);
    assert.match(markdownReleaseRecord(r.record), /NOT_EVALUATED/);
});

test('matches the existing exact release policy for intentional frontend and Edge operations', async () => {
    const front = fixture();
    const edge = fixture();
    const a = await generateReleaseRecord({ intent, operation: 'frontend', phase: 'candidate' }, front);
    const b = await generateReleaseRecord({ intent, operation: 'edge-functions', phase: 'candidate' }, edge);
    assert.equal(a.state, 'CANDIDATE');
    assert.equal(b.state, 'CANDIDATE');
    assert.deepEqual(front.calls, edge.calls);
    assert.deepEqual(a.record.ci, b.record.ci);
    assert.equal(b.record.production.edge.state, 'UNVERIFIED');
});

test('off, unsupported operation, or wrong event cannot read GitHub or production', async () => {
    for (const [i, operation, state] of [
        [{ ...intent, deployProduction: false }, 'frontend', 'OFF'],
        [intent, 'migrations', 'HOLD'],
        [{ ...intent, eventName: 'pull_request' }, 'frontend', 'HOLD'],
        [{ ...intent, ref: 'refs/heads/other' }, 'edge-functions', 'HOLD'],
    ]) {
        const dep = fixture();
        assert.deepEqual(await generateReleaseRecord({ intent: i, operation, phase: 'candidate' }, dep), { state, record: null });
        assert.equal(dep.calls.length, 0);
    }
});

test('wrong head, missing job, newer failed run, or moving main hold without saving a release record', async () => {
    for (const dep of [
        fixture({ runs: [run(100, 'success', other)] }),
        fixture({ jobs: cleanJobs.slice(1) }),
        fixture({ runs: [run(100), run(101, 'failure')] }),
        fixture({ main: [sha, other] }),
        fixture({ runs: [] }),
    ]) {
        assert.deepEqual(await generateReleaseRecord({ intent, operation: 'frontend', phase: 'candidate' }, dep), { state: 'HOLD', record: null });
        assert.equal(dep.calls.includes('frontend'), false);
    }
});

test('frontend postflight verifies only the served identity and preserves unknown fields', async () => {
    const dep = fixture();
    const r = await generateReleaseRecord({ intent, operation: 'frontend', phase: 'live' }, dep);
    assert.equal(r.state, 'VERIFIED_LIVE');
    assert.deepEqual(r.record.production.frontend, { state: 'VERIFIED', sha });
    for (const field of ['edge', 'schema', 'settings']) {
        assert.deepEqual(r.record.production[field], { state: 'UNVERIFIED' });
    }
    assert.match(markdownReleaseRecord(r.record), /edge: UNVERIFIED/);
    assert.equal(r.record.acceptance, 'NOT_EVALUATED');
});

test('wrong served SHA and trying to infer Edge from a frontend check fail closed', async () => {
    const wrong = fixture({ served: other });
    const edge = fixture();
    assert.deepEqual(await generateReleaseRecord({ intent, operation: 'frontend', phase: 'live' }, wrong), { state: 'HOLD', record: null });
    assert.deepEqual(await generateReleaseRecord({ intent, operation: 'edge-functions', phase: 'live' }, edge), { state: 'HOLD', record: null });
    assert.equal(edge.calls.length, 0);
});


const workflowEnv = {
    DEPLOY_PRODUCTION: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REF: 'refs/heads/main', GITHUB_REPOSITORY: 'relativityE/speaksharp',
    EXPECTED_HEAD_SHA: sha, GITHUB_SHA: sha, OPERATION: 'frontend',
};

test('shadow CLI emits candidate JSON and live Markdown from the same trusted readers', async () => {
    const candidate = await runReleaseRecordShadow(['--phase=candidate', '--format=json'], workflowEnv, fixture());
    assert.equal(candidate.exitCode, 0);
    assert.equal(JSON.parse(candidate.output).record.state, 'CANDIDATE');
    const live = await runReleaseRecordShadow(['--phase=live', '--format=markdown'], workflowEnv, fixture());
    assert.equal(live.exitCode, 0);
    assert.match(live.output, /VERIFIED_LIVE/);
    assert.match(live.output, /MVP acceptance: NOT_EVALUATED/);
});

test('shadow CLI has no caller-supplied receipt input or authorization outputs', async () => {
    const dep = fixture();
    const wrong = await runReleaseRecordShadow(['--phase=candidate', '--receipt=forged.json'], workflowEnv, dep);
    assert.equal(wrong.exitCode, 2);
    assert.equal(dep.calls.length, 0);
    const noOp = await runReleaseRecordShadow(['--phase=candidate'], { ...workflowEnv, DEPLOY_PRODUCTION: 'false' }, dep);
    assert.deepEqual(JSON.parse(noOp.output), { state: 'OFF', record: null });
    assert.equal(dep.calls.length, 0);
    const failed = await runReleaseRecordShadow(['--phase=candidate'], workflowEnv, fixture({ runs: [] }));
    assert.equal(failed.exitCode, 1);
    assert.deepEqual(JSON.parse(failed.output), { state: 'HOLD', record: null });
});
