import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateReleaseDocsTrigger as evaluate } from '../../scripts/release-docs-refresh-trigger.mjs';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';
const sha = 'a'.repeat(40), other = 'b'.repeat(40);
const full_name = 'relativityE/speaksharp';
const repo = { full_name };
const base = { conclusion: 'success', status: 'completed', head_sha: sha, head_branch: 'main',
    repository: repo, head_repository: repo, run_attempt: 2 };
const recordRun = { ...base, id: 3, name: 'Release record', event: 'workflow_run', path: '.github/workflows/release-record.yml' };
const ciRun = { ...base, id: 4, event: 'push', path: '.github/workflows/ci.yml' };
const input = { eventName: 'workflow_run', repository: full_name, ref: 'refs/heads/main', checkoutSha: sha,
    event: { action: 'completed', repository: repo, workflow_run: recordRun } };
const serialized = (state = 'CANDIDATE', opts = {}) => JSON.stringify({ state, record: {
    schemaVersion: 2, state, phase: state === 'VERIFIED_LIVE' ? 'live' : 'candidate', operation: 'frontend', releaseSha: sha,
    observedAt: '2026-12-09T03:00:00Z', ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 4, attempt: 2 },
    requiredJobs: REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'success' })),
    production: { frontend: state === 'VERIFIED_LIVE' ? { state: 'VERIFIED', sha, source: 'https://speaksharp-public.vercel.app' } : { state: 'UNVERIFIED' },
        edge: { state: 'UNVERIFIED' }, schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } },
    acceptance: 'NOT_EVALUATED', recordRun: { workflow: 'release-record.yml', runId: 3, attempt: 2 },
    controls: { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' }, ...opts,
}});
const fake = (overrides = {}) => {
    const calls = [];
    const see = (role, fn) => (...args) => { calls.push([role, ...args]); return fn(...args); };
    return { calls, ports: {
        readMainSha: see('main', () => sha), readRun: see('run', id => id === 3 ? recordRun : ciRun),
        readArtifact: see('artifact', () => serialized()), plan: see('plan', () => ({ state: 'PLAN', baseSha: sha })),
        ...overrides,
    } };
};

test('only a trusted completed candidate yields numeric run/attempt and exact SHA for an isolated publisher job', async () => {
    const t = fake();
    assert.deepEqual(await evaluate(input, t.ports), { state: 'PLAN', runId: 3, attempt: 2, baseSha: sha });
    assert.deepEqual(t.calls, [['main'], ['run',3,2], ['artifact',3,2], ['run',4,2], ['plan',3,2]]);
});
test('PR, wrong name, manual, incomplete, failed, wrong repo and fork events do not get as far as GitHub calls', async () => {
    for (const bad of [{ eventName: 'pull_request' }, { ref: 'refs/heads/branch' }, { repository: 'outside/speaksharp' },
        { event: { ...input.event, action: 'requested' } },
        ...[{ conclusion: 'failure' }, { status: 'in_progress' }, { event: 'workflow_dispatch' },
            { head_repository: { full_name: 'outside/speaksharp' } }, { name: 'CI - Test Audit' }].map(patch =>
            ({ event: { ...input.event, workflow_run: { ...recordRun, ...patch } } })),
    ]) {
        const t = fake();
        assert.equal((await evaluate({ ...input, ...bad }, t.ports)).reason, 'ineligible_event');
        assert.deepEqual(t.calls, []);
    }
});
test('an untrusted API path/attempt or drift cannot download the artifact', async () => {
    for (const patch of [{ path: '.github/workflows/lookalike.yml' }, { run_attempt: 1 }, { status: 'in_progress' }]) {
        const t = fake({ readRun: () => ({ ...recordRun, ...patch }) });
        assert.equal((await evaluate(input, t.ports)).reason, 'untrusted_run');
        assert.deepEqual(t.calls, [['main']]);
    }
    const t = fake({ readMainSha: () => other });
    assert.equal((await evaluate(input, t.ports)).reason, 'main_moved');
    assert.deepEqual(t.calls, []);
});
test('wrong artifact attempt, wrong SHA and malformed records cannot produce a plan', async () => {
    for (const [artifact, reason] of [
        [serialized('CANDIDATE', { recordRun: { workflow: 'release-record.yml', runId: 3, attempt: 1 } }), 'unbound_record'],
        [serialized('CANDIDATE', { releaseSha: other }), 'wrong_candidate'],
        ['{', 'invalid_record'],
    ]) {
        const t = fake({ readArtifact: () => artifact });
        assert.equal((await evaluate(input, t.ports)).reason, reason);
        assert.deepEqual(t.calls, [['main'], ['run',3,2]]);
    }
});
test('a live record is a no-op; a candidate with unproven CI cannot submit a draft', async () => {
    const t = fake({ readArtifact: () => serialized('VERIFIED_LIVE') });
    assert.equal((await evaluate(input, t.ports)).reason, 'not_candidate');
    assert.deepEqual(t.calls, [['main'], ['run',3,2]]);
    const badCi = fake({ readRun: id => id === 3 ? recordRun : { ...ciRun, head_sha: other } });
    assert.equal((await evaluate(input, badCi.ports)).reason, 'untrusted_candidate');
    assert.ok(!badCi.calls.some(([name]) => name === 'plan'));
});
test('a no-op after refresh merge, an existing draft, or a stale plan cannot reach publisher', async () => {
    for (const [plan, expected] of [
        [{ state: 'NOOP', reason: 'below_refresh_threshold' }, 'NOOP'],
        [{ state: 'EXISTS', number: 8 }, 'EXISTS'],
        [{ state: 'PLAN', baseSha: other }, 'HOLD'],
    ]) assert.equal((await evaluate(input, fake({ plan: () => plan }).ports)).state, expected);
});
test('workflow keeps candidate read job and opt-in writer separate, with no deployment or merge capability exercised', () => {
    const s = readFileSync(new URL('../../.github/workflows/release-docs-draft.yml', import.meta.url), 'utf8');
    const [read, write] = s.split('\n  publish:\n');
    assert.match(read, /permissions: \{\}/);
    assert.match(read, /actions: read\n\s+contents: read\n\s+pull-requests: read/);
    assert.doesNotMatch(read, /private-key|contents: write|pull-requests: write|--publish/);
    assert.match(write, /needs\.plan\.outputs\.publish == 'true'/);
    assert.match(write, /vars\.RELEASE_DOCS_PUBLISHER_ENABLED == 'true'/);
    assert.match(write, /environment: docs-refresh-publisher/);
    assert.match(write, /repositories: speaksharp/);
    assert.match(write, /--publish "\$RECORD_RUN_ID" "\$RECORD_ATTEMPT"/);
    assert.doesNotMatch(s, /SUPABASE|production-db|gh pr merge|--force|pull_request_target|workflow_dispatch/);
});
