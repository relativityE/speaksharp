"use strict";
// #9 (Sam, 16 Dec): the ordinary route's launcher/readback process split, end to end with fake credentials. The hosted
// boundary (hosted-ordinary-entry.cjs) launches the browser child through run-owned-browser.cjs and settles through the real
// ordinaryReadback; publishOrdinary builds the uploaded disposition. Fixture-only: no provider, browser or database is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {runHostedOrdinary} = require('../hosted-ordinary-entry.cjs');
const {ordinaryReadback} = require('../ordinary-readback.cjs');
const {publishOrdinary} = require('../hosted-ordinary-cli.cjs');
const {readbackContract} = require('../../harness/draft-adapters/durable-save-oracle.cjs');
const {DISPATCHES} = require('../regression-sequence.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW = '.github/workflows/nightly-node.yml';
const sha = 'a'.repeat(40);
const servedSha = 'b'.repeat(40);
const domain = 'nightly.example.test';
const LEG = 'J4.b'; // no reviewed take witness, so the readback is the last PASS condition
const [suite] = Object.keys(DISPATCHES.find(d => d.id === LEG).suites);
const FAKE = {POSTHOG_PERSONAL_API_KEY: 'fake-posthog-read-key-9f3c', POSTHOG_PROJECT_ID: '424242',
    POSTHOG_API_HOST: 'https://posthog.invalid'};

async function split(t, {creds = true, release = servedSha, product = 'PASS', attempt = 1} = {}) {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'ordinary-split-'));
    t.after(() => fs.rm(cwd, {recursive: true, force: true}));
    const env = {GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: REPO, GITHUB_WORKFLOW_REF: `${REPO}/${WORKFLOW}@refs/heads/main`,
        GITHUB_EVENT_NAME: 'schedule', GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1',
        GITHUB_RUN_ID: '501', GITHUB_SHA: sha, PATH: '/usr/bin', RUNNER_TEMP: cwd, LIVE_TEST_EMAIL_DOMAIN: domain,
        SUPABASE_URL: 'https://' + readbackContract.host, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role-not-a-secret',
        ...(creds ? FAKE : {})};
    const seen = {childEnvs: [], asks: [], readbackEnvs: []};
    const inject = {
        observer: {qualify: async a => {
            seen.asks.push(a);
            return {status: 0, evidence: {verdict: 'QUALIFIED', release_sha: a.release, journey_id: a.journeyId,
                traffic_type: 'canary', stages_declared: a.stages, attempts_declared: a.attemptIds}};
        }},
        evaluate: async (r, readback, {baseEnv}) => {
            seen.readbackEnvs.push(baseEnv);
            return {suite: r.suite, release: r.release, errors: [], rows: [{step: 'product', verdict: product}]};
        },
    };
    const ports = {
        readGithub: async () => ({id: 501, run_attempt: attempt, repository: {full_name: REPO}, head_repository: {full_name: REPO},
            event: 'schedule', head_branch: 'main', head_sha: sha, path: WORKFLOW, status: 'in_progress',
            created_at: '2026-12-10T03:07:00Z'}),
        discoverServed: async () => ({allowed: true, state: 'SERVED', releaseSha: servedSha}),
        isAncestor: async (r, c) => r === servedSha && c === sha,
        readServedSha: async () => servedSha,
        readAdmission: async identity => ({...identity, domain, allowedWrites: 'run-owned-account-only', coachProvider: 'none', maxCreates: 1}),
        reserve: async () => true,
        launch: async ({cwd: dir, env: childEnv}) => {
            seen.childEnvs.push(childEnv);
            const out = path.join(dir, 'test-results', 'rwt');
            await fs.mkdir(out, {recursive: true});
            await fs.writeFile(path.join(out, suite + '.receipt.json'), JSON.stringify({suite, release, meta: {},
                testStatus: product === 'FAIL' ? 'failed' : 'passed',
                readback: {journeys: [{journeyId: 'journey-split-fixture', stages: ['session_saved'], attemptIds: ['attempt-a']}],
                    missingBindings: []},
                rows: [{step: 'receipt content-free', verdict: 'PASS'}, {step: 'product assertion', verdict: product},
                    {step: 'run-owned cleanup', verdict: 'PASS'}]}));
            return {code: product === 'FAIL' ? 1 : 0, drained: true};
        },
        settle: ordinaryReadback({cwd, env, inject, suites: [suite]}),
    };
    const result = await runHostedOrdinary({env, cwd, checkoutSha: sha, servedSha, dispatchId: LEG, ports});
    return {seen, result, published: publishOrdinary(result, LEG)};
}

const leaks = (value) => Object.values(FAKE).filter(v => v.startsWith('fake') || v === FAKE.POSTHOG_PROJECT_ID)
    .some(v => JSON.stringify(value).includes(v));

test('the read credentials stay in the parent: never in the browser child env or the uploaded disposition', async t => {
    const {seen, result, published} = await split(t);
    assert.equal(seen.childEnvs.length, 1, 'the browser child launched once');
    assert.deepEqual(Object.keys(seen.childEnvs[0]).filter(k => /POSTHOG/i.test(k)), []);
    assert.equal(leaks(seen.childEnvs[0]), false, 'no credential value reaches the child under another name');
    assert.equal(seen.asks.length, 1, 'the parent asked the readback exactly once, for this journey');
    assert.equal(seen.asks[0].release, servedSha);
    assert.equal(seen.readbackEnvs[0].SUPABASE_SERVICE_ROLE_KEY, undefined, 'the readback process gets no service-role key');
    assert.equal(leaks(published), false, 'the uploaded disposition carries no credential value');
    assert.equal(leaks(result.identity ?? {}), false);
    assert.deepEqual(published.legs, {[LEG]: 'PASS'});
    assert.equal(published.reason, 'scored-settled-receipts');
});

test('negative control: without the read credentials the same scored PASS stays HOLD, and nothing is read back', async t => {
    const {seen, published} = await split(t, {creds: false});
    assert.deepEqual(seen.asks, []);
    assert.deepEqual(published.legs, {[LEG]: 'HOLD'});
    assert.equal(published.reason, 'independent-telemetry-readback-not-proven');
});

test('a missing credential never turns an observed FAIL into PASS and never erases it', async t => {
    for (const creds of [false, true]) {
        const {published} = await split(t, {creds, product: 'FAIL'});
        assert.deepEqual(published.legs, {[LEG]: 'FAIL'}, `creds=${creds}`);
    }
});

test('a receipt from another served build, or another run attempt, never PASSes', async t => {
    const other = await split(t, {release: 'c'.repeat(40)});
    assert.notEqual(other.published.legs[LEG], 'PASS');
    const attempt2 = await split(t, {attempt: 2});
    assert.equal(attempt2.seen.childEnvs.length, 0, 'a second attempt launches no browser');
    assert.equal(attempt2.published.executed, false);
    assert.notEqual(attempt2.published.legs?.[LEG], 'PASS');
});
