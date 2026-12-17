"use strict";
// Sam (2026-12-14): through the TOP-LEVEL issuer (`run`) with a fake transport, a missing additional scope or unproven
// prior cleanup must refuse BEFORE any claim. The authority bytes are the generator's own output; the source checks run
// against a throwaway git repository; every GitHub/public request is answered by an in-memory table. Fixture values only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { run } = require('../prepare-hosted-browser-admission.cjs');
const { FILES, buildNightlyAuthorityFiles } = require('../make-nightly-authority-files.cjs');
const { readReviewedSourcePair } = require('../reviewed-source-compatibility.cjs');

const REPO = 'relativityE/speaksharp';
const GH = `https://api.github.com/repos/${REPO}`;
const PUBLIC = 'https://speaksharp-public.vercel.app/';
const PIN = 'd'.repeat(40);
const STATE_ROOT = '1'.repeat(40);
const BASELINE = '6'.repeat(40);
const STATE_TIP = '2'.repeat(40);
const STATE_TREE = '3'.repeat(40);
const NONCE = 'c'.repeat(64);
const ARRIVED = '2026-12-15T03:12:00Z';

function fixtureRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'issuer-order-'));
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.test');
    git('config', 'user.name', 'fixture');
    git('config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(dir, 'served.txt'), 'served\n');
    git('add', '.');
    git('commit', '-q', '-m', 'served');
    const served = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(dir, 'source.txt'), 'source\n');
    git('add', '.');
    git('commit', '-q', '-m', 'source');
    return { dir, served, head: git('rev-parse', 'HEAD') };
}

const b64 = (bytes) => ({ type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') });
const blob = (sha, value) => { const bytes = Buffer.from(JSON.stringify(value)); return { sha, encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }; };

function scenario(t, { withScope = true, stateFiles = {}, baselineDiverged = false } = {}) {
    const repo = fixtureRepo();
    t.after(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
    const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'issuer-temp-'));
    t.after(() => fs.rmSync(runnerTemp, { recursive: true, force: true }));
    const reviewedSource = readReviewedSourcePair({ cwd: repo.dir, servedSha: repo.served, currentSha: repo.head, approvedSha: repo.head });
    const built = buildNightlyAuthorityFiles({ reviewedSource, orchestrationSha: repo.head, stateRoot: STATE_ROOT,
        domain: 'fixture.example.test', actorId: 37, nonce: NONCE, notBefore: '2026-12-15T03:05:00Z', notAfter: '2026-12-15T04:00:00Z' });
    const contents = (file) => `${GH}/contents/tools/cloud-test/config/nightly/${file}?ref=${PIN}`;
    const tree = Object.entries(stateFiles).map(([p], i) => ({ path: p, type: 'blob', sha: String(i + 7).repeat(40).slice(0, 40) }));
    const routes = new Map([
        [PUBLIC, () => new Response(`<script>window.__APP_RELEASE__="${repo.served}";</script>`)],
        [`${GH}/compare/${repo.served}...main`, () => Response.json({ status: 'ahead', behind_by: 0, base_commit: { sha: repo.served } })],
        [`${GH}/actions/runs/4242/attempts/1`, () => Response.json({ id: 4242, run_attempt: 1, event: 'workflow_dispatch', status: 'in_progress',
            head_branch: 'main', head_sha: repo.head, path: '.github/workflows/nightly-node.yml', repository: { full_name: REPO },
            head_repository: { full_name: REPO }, actor: { id: 37 }, triggering_actor: { id: 37 }, created_at: ARRIVED })],
        ...Object.values(FILES).map((f) => [contents(f), () => Response.json(b64(built.files.get(f)))]),
        [`${GH}/git/ref/heads/nightly-regression-state`, () => Response.json({ ref: 'refs/heads/nightly-regression-state', object: { type: 'commit', sha: STATE_TIP } })],
        [`${GH}/compare/${BASELINE}...${STATE_TIP}`, () => Response.json(baselineDiverged ? { status: 'diverged', behind_by: 3, base_commit: { sha: '8'.repeat(40) } }
            : { status: 'ahead', behind_by: 0, base_commit: { sha: BASELINE } })],
        [`${GH}/git/commits/${STATE_TIP}`, () => Response.json({ sha: STATE_TIP, tree: { sha: STATE_TREE } })],
        [`${GH}/git/trees/${STATE_TREE}?recursive=1`, () => Response.json({ sha: STATE_TREE, truncated: false, tree })],
        ...tree.map((item, i) => [`${GH}/git/blobs/${item.sha}`, () => Response.json(blob(item.sha, Object.values(stateFiles)[i]))]),
    ]);
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const method = options?.method ?? 'GET';
        calls.push([method, String(url)]);
        const route = method === 'GET' ? routes.get(String(url)) : undefined;
        // Anything unrouted (including every claim write) fails closed, so the claim can never succeed here.
        return route ? route() : new Response('{"message":"fixture: not routed"}', { status: 404 });
    });
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-15T03:13:00Z') });
    const env = {
        GH_TOKEN: 'fake-test-token', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO,
        GITHUB_WORKFLOW_REF: `${REPO}/.github/workflows/nightly-node.yml@refs/heads/main`, GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '4242', GITHUB_SHA: repo.head,
        RUNNER_TEMP: runnerTemp, NIGHTLY_KICKOFF_MODE: 'full-once', NIGHTLY_APPROVAL_NONCE: NONCE, NIGHTLY_EXPECTED_RELEASE_SHA: repo.served,
        NIGHTLY_AUTHORITY_COMMIT: PIN, NIGHTLY_CLEANUP_BASELINE_COMMIT: BASELINE, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-12',
        ...built.environment,
    };
    if (!withScope) delete env.NIGHTLY_ADDITIONAL_SCOPE_SHA256;
    return { env, cwd: repo.dir, calls, served: repo.served, head: repo.head };
}

const writes = (calls) => calls.filter(([m]) => m !== 'GET');
const claimReads = (calls) => calls.filter(([, u]) => u.startsWith(`${GH}/compare/${STATE_ROOT}...`));

test('missing additional scope refuses before the cleanup read and before any claim', async (t) => {
    const s = scenario(t, { withScope: false });
    const result = await run(s.env, s.cwd);
    assert.deepEqual(result, { admitted: false, reason: 'nightly-parent-manual-additional-scope-required' });
    assert.deepEqual(writes(s.calls), []);
    assert.equal(s.calls.some(([, u]) => u.includes('nightly-regression-state')), false);
    // It got past the source and authority reads, so the refusal is the scope check itself.
    assert.ok(s.calls.some(([, u]) => u.endsWith(`${FILES.pairs}?ref=${PIN}`)));
});

test('an uncleared prior claim (the Dec 12 shape) refuses before any claim', async (t) => {
    const s = scenario(t, { stateFiles: { 'occurrence/2026-12-12.json': { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-12T03:00:00Z',
        runId: '49002004878', attempt: 1, sourceSha: 'a'.repeat(40), servedSha: 'b'.repeat(40), policyDigest: 'e'.repeat(64) } } });
    const result = await run(s.env, s.cwd);
    assert.equal(result.admitted, false);
    assert.equal(result.reason, 'nightly-prior-cleanup-record-missing');
    assert.deepEqual(writes(s.calls), []);
    assert.deepEqual(claimReads(s.calls), []);
});

test('a missing cleanup baseline, or one the state ref does not descend from, refuses before any claim', async (t) => {
    const noBaseline = scenario(t);
    delete noBaseline.env.NIGHTLY_CLEANUP_BASELINE_COMMIT;
    assert.equal((await run(noBaseline.env, noBaseline.cwd)).reason, 'nightly-cleanup-baseline-not-installed');
    assert.deepEqual(writes(noBaseline.calls), []);
    t.mock.restoreAll();
    t.mock.timers.reset();
    const wrongBaseline = scenario(t, { baselineDiverged: true });
    assert.equal((await run(wrongBaseline.env, wrongBaseline.cwd)).reason, 'nightly-cleanup-baseline-not-ancestor');
    assert.deepEqual(writes(wrongBaseline.calls), []);
    assert.deepEqual(claimReads(wrongBaseline.calls), []);
});

test('CONTROL: with scope present and no prior claim, the same fixture reaches the claim (which the fake refuses)', async (t) => {
    const s = scenario(t);
    const result = await run(s.env, s.cwd);
    assert.equal(result.admitted, false);
    assert.equal(result.reason, 'nightly-parent-state-claim-unverified');
    // The claim began: it read the state ref again and compared the pinned state root, then the fake transport refused it.
    assert.equal(claimReads(s.calls).length, 1);
    assert.ok(s.calls.some(([, u]) => u.endsWith(`${FILES.scope}?ref=${PIN}`)));
});
