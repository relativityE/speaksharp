"use strict";
// The cleanup writer crashed in run 53012000944 because only a real process starts it as the main module, and every test had
// loaded it as a library. Here each nightly script a workflow starts runs as its own process, with no network.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WRITER_JOBS } = require('../cleanup-writer-jobs.cjs');
const { selectionRecord } = require('../nightly-plan.cjs');
const { FILES, buildNightlyAuthorityFiles } = require('../make-nightly-authority-files.cjs');
const { readReviewedSourcePair } = require('../reviewed-source-compatibility.cjs');
const { KEY, STATE_COMMIT, RECORD } = require('../executed-run-cleanup.cjs');

const TOOLS = path.join(__dirname, '..'), WORKFLOWS = path.join(TOOLS, '../../../.github/workflows');
let dir;
before(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-entry-')); });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
/** One script as its own process. `preload` runs first and replaces the network. */
const start = (script, { env = {}, preload, cwd } = {}) => new Promise(resolve => {
    const file = path.join(fs.mkdtempSync(path.join(dir, 'p-')), 'preload.cjs');
    fs.writeFileSync(file, preload ?? 'globalThis.fetch = async () => { throw Error("no network in this test"); };\n');
    execFile(process.execPath, ['--require', file, path.join(TOOLS, script)], { cwd: cwd ?? path.dirname(file), timeout: 30_000,
        env: { PATH: path.dirname(file), HOME: path.dirname(file), TMPDIR: path.dirname(file), ...env } },
    (error, stdout, stderr) => resolve({ code: error ? error.code : 0, killed: error?.killed === true, stdout, stderr }));
});
const STARTED = [...new Set(fs.readdirSync(WORKFLOWS).filter(f => f.endsWith('.yml')).flatMap(f =>
    [...fs.readFileSync(path.join(WORKFLOWS, f), 'utf8').matchAll(/tools\/cloud-test\/nightly\/([\w.-]+\.cjs)/g)].map(m => m[1])))].sort();

test('the workflows start the scripts this file covers', () => {
    for (const name of ['prepare-hosted-browser-admission.cjs', 'nightly-cleanup-writer-cli.cjs', 'hosted-nightly-report-cli.cjs', 'nightly-duration-gate-cli.cjs'])
        assert.ok(STARTED.includes(name), name);
});

test('every nightly script a workflow starts loads completely as its own process', async () => {
    const results = [];
    for (let i = 0; i < STARTED.length; i += 4)
        results.push(...await Promise.all(STARTED.slice(i, i + 4).map(async name => [name, await start(name)])));
    for (const [name, r] of results) {
        assert.equal(r.killed, false, `${name} did not finish`);
        assert.doesNotMatch(r.stderr, /TypeError|ReferenceError|SyntaxError|Cannot find module|circular dependency/, `${name}: ${r.stderr.slice(0, 600)}`);
    }
});

test('no nightly module loads itself back, however late', () => {
    const needs = Object.fromEntries(fs.readdirSync(TOOLS).filter(f => f.endsWith('.cjs')).map(f => [f,
        [...new Set([...fs.readFileSync(path.join(TOOLS, f), 'utf8').matchAll(/require\('\.\/([\w.-]+\.cjs)'\)/g)].map(m => m[1]))]]));
    const reaches = (from) => { const seen = new Set(), next = [...needs[from]];
        while (next.length) { const f = next.pop(); if (!seen.has(f)) { seen.add(f); next.push(...(needs[f] ?? [])); } } return seen; };
    // These two load each other on purpose: the claim script loads the lookup only while it runs, after its own exports are set.
    assert.deepEqual(Object.keys(needs).filter(f => reaches(f).has(f)).sort(), ['nightly-run-inventory-claim.cjs', 'private-proof-lookup.cjs']);
});

test('the issuer, started as the workflow starts it, reaches its own refusal', async () => {
    const r = await start('prepare-hosted-browser-admission.cjs');
    assert.equal(r.code, 78, r.stderr);
    assert.equal(JSON.parse(r.stdout).admitted, false);
});

/**
 * The issuer as the workflow starts it, on the state run 53012000944 left, for an approved manual run 4242. The checkout is a
 * real two-commit repository and the approval files come from their own generator. The live page and GitHub answer from memory,
 * and any other request fails. `cleanup` puts the missing record there already; `change` is source text run on that GitHub record (executed-run-github.cjs).
 */
async function issue({ change = '', cleanup = false } = {}) {
    const at = fs.mkdtempSync(path.join(dir, 'issue-')), cwd = path.join(at, 'checkout'), temp = path.join(at, 'temp'), saved = path.join(at, 'state.json');
    fs.mkdirSync(cwd); fs.mkdirSync(temp);
    const git = (...a) => execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const commit = (name) => { fs.writeFileSync(path.join(cwd, name), `${name}\n`); git('add', '.');
        git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', name); return git('rev-parse', 'HEAD'); };
    git('init', '-q');
    const served = commit('served'), head = commit('source'), pin = 'd'.repeat(40), nonce = 'c'.repeat(64), repo = '/repos/relativityE/speaksharp';
    const built = buildNightlyAuthorityFiles({ reviewedSource: readReviewedSourcePair({ cwd, servedSha: served, currentSha: head, approvedSha: head }),
        orchestrationSha: head, stateRoot: STATE_COMMIT, domain: 'fixture.example.test', actorId: 37, nonce, notBefore: '2027-01-02T15:00:00Z', notAfter: '2027-01-02T16:00:00Z' });
    const answers = { [`${repo}/compare/${served}...main`]: { status: 'ahead', behind_by: 0, base_commit: { sha: served } },
        [`${repo}/actions/runs/4242/attempts/1`]: { id: 4242, run_attempt: 1, event: 'workflow_dispatch', status: 'in_progress', head_branch: 'main', head_sha: head,
            path: '.github/workflows/nightly-node.yml', repository: { full_name: 'relativityE/speaksharp' }, head_repository: { full_name: 'relativityE/speaksharp' },
            actor: { id: 37 }, triggering_actor: { id: 37 }, created_at: '2027-01-02T15:10:00Z' },
        ...Object.fromEntries(Object.values(FILES).map(f => { const bytes = built.files.get(f);
            return [`${repo}/contents/tools/cloud-test/config/nightly/${f}?ref=${pin}`, { type: 'file', encoding: 'base64', size: bytes.length, content: bytes.toString('base64') }]; })) };
    const preload = `const g = require(${JSON.stringify(path.join(__dirname, 'executed-run-github.cjs'))}).github({ cleanup: ${cleanup} });
        const answers = ${JSON.stringify(answers)};
        ${change}
        Date.now = () => Date.parse('2027-01-02T15:11:00Z');
        globalThis.fetch = async (url, { method = 'GET', body } = {}) => { const u = new URL(url), at = u.pathname + u.search;
            if (u.origin === 'https://speaksharp-public.vercel.app' && at === '/') return new Response('<script>window.__APP_RELEASE__="${served}";</script>');
            if (u.origin !== 'https://api.github.com') throw Error('no other host in this test');
            return Response.json(method === 'GET' && Object.hasOwn(answers, at) ? answers[at] : await g.api(method, at, body && JSON.parse(body))); };
        process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(saved)}, JSON.stringify({ files: g.store.files(), writes: g.writes() })));`;
    const r = await start('prepare-hosted-browser-admission.cjs', { cwd, preload, env: { PATH: process.env.PATH, GH_TOKEN: 'test-only', GITHUB_ACTIONS: 'true',
        GITHUB_REPOSITORY: 'relativityE/speaksharp', GITHUB_WORKFLOW_REF: 'relativityE/speaksharp/.github/workflows/nightly-node.yml@refs/heads/main',
        GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: '4242',
        GITHUB_SHA: head, RUNNER_TEMP: temp, NIGHTLY_KICKOFF_MODE: 'full-once', NIGHTLY_APPROVAL_NONCE: nonce, NIGHTLY_EXPECTED_RELEASE_SHA: served,
        NIGHTLY_AUTHORITY_COMMIT: pin, NIGHTLY_CLEANUP_BASELINE_COMMIT: STATE_COMMIT, NIGHTLY_CLEANUP_BASELINE_DATE: '2026-12-13', ...built.environment } });
    return { ...r, result: JSON.parse(r.stdout), head, served, ...JSON.parse(fs.readFileSync(saved, 'utf8')), legs: fs.existsSync(path.join(temp, 'nightly-authorized-browser-legs')) };
}
const OWN = 'occurrence/2027-01-02-run-4242.json', CLEANUP = `cleanup/${KEY}.json`;
/** Exit 0, and everything the workflow step reads from the output before it lets any leg start. */
function admitted(r) {
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    assert.equal(r.result.admitted, true);
    assert.equal(r.result.dispositions.length, 11);
    assert.match(r.result.stateCommit, /^[a-f0-9]{40}$/);
    assert.match(r.result.additionalDigest, /^[a-f0-9]{64}$/);
    assert.match(r.result.planDigest, /^[a-f0-9]{64}$/);
    assert.equal(r.result.planLegs.length, 23);
    assert.deepEqual([r.files[OWN].runId, r.files[OWN].sourceSha, r.files[OWN].servedSha], ['4242', r.head, r.served]);
    assert.equal(r.legs, true);
}

test('the issuer process writes the missing cleanup record, then reserves its own run, and exits 0', async () => {
    const r = await issue();
    admitted(r);
    assert.deepEqual(r.files[CLEANUP], RECORD);
    assert.equal(r.writes, 6, 'three for the record, three for the reservation');
});

test('the issuer process admits as before when that record is already there: it only reserves, and exits 0', async () => {
    const r = await issue({ cleanup: true });
    admitted(r);
    assert.deepEqual(r.files[CLEANUP], RECORD);
    assert.equal(r.writes, 3);
});

test('the issuer process exits 78 and writes nothing when GitHub no longer shows both legs passing', async () => {
    const r = await issue({ change: "g.named('coaching-j3-b / coaching').conclusion = 'failure';" });
    assert.equal(r.code, 78, r.stderr);
    assert.deepEqual(r.result, { admitted: false, reason: 'nightly-prior-cleanup-record-missing' });
    assert.equal(r.writes, 0);
    assert.deepEqual([OWN, CLEANUP].filter(f => Object.hasOwn(r.files, f)), []);
    assert.equal(r.legs, false);
});

test('the cleanup writer, started as the workflow starts it, records both legs of a selected run', async () => {
    const RUN = '53012000944', key = `2026-12-31-run-${RUN}`;
    const sourceSha = 'ea9ece8237a88570c08902a0c9af251a161fe524', servedSha = '7d91ff05cd0fcae3945f74a9548faf251436d254';
    const claim = { schema: 'speaksharp-nightly-claim/v1', slot: '2026-12-31T03:00:00Z', runId: RUN, attempt: 1, sourceSha, servedSha, policyDigest: '1'.repeat(64) };
    const { plan } = selectionRecord({ binding: { state: 'MATCH', servedSha }, checkoutSha: sourceSha, input: { runId: RUN, attempt: 1,
        request: { mode: 'custom', ids: ['J3.a::AHT-02:same-target-numeric', 'J3.b::AHT-03:same-target-numeric'] }, authorized: ['J3.a', 'J3.b'] } });
    const RECEIPTS = Object.fromEntries(['J3.a', 'J3.b'].map(leg => [`coaching-${leg.toLowerCase().replace('.', '-')}`, JSON.stringify({ qualification: 'nightly-only', admitted: true,
        executed: true, stop: false, executedLegs: [leg], legs: { [leg]: 'PASS' }, binding: { runId: RUN, attempt: 1, orchestrationSha: sourceSha, servedSha } })]));
    const root = path.join(dir, 'receipts'), out = path.join(dir, 'state.json');
    for (const row of WRITER_JOBS.filter(r => Object.hasOwn(RECEIPTS, r.job))) {
        fs.mkdirSync(path.join(root, row.artifact(RUN)), { recursive: true });
        fs.writeFileSync(path.join(root, row.artifact(RUN), row.file), RECEIPTS[row.job]);
    }
    const initial = { [`occurrence/${key}.json`]: `${JSON.stringify(claim)}\n`, [`plan/${key}.json`]: `${JSON.stringify(plan)}\n` };
    // GitHub's REST answers come from the same in-memory git store the other state tests use; its ids are repeatable.
    const preload = `const { gitStore } = require(${JSON.stringify(path.join(__dirname, 'git-store.cjs'))});
        const store = gitStore(${JSON.stringify(initial)});
        globalThis.fetch = async (url, { method, body }) => new Response(JSON.stringify(await store.api(method, new URL(url).pathname + new URL(url).search, body && JSON.parse(body))));
        process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ files: store.files(), writes: store.writes() })));`;
    const needs = Object.fromEntries(WRITER_JOBS.map(({ job }) => [job, Object.hasOwn(RECEIPTS, job)
        ? { result: 'success', outputs: { next_safe: 'true', test_step: 'success' } } : { result: 'skipped', outputs: {} }]));
    const r = await start('nightly-cleanup-writer-cli.cjs', { preload, env: { GH_TOKEN: 'test-only', GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1',
        NIGHTLY_NEEDS: JSON.stringify(needs), NIGHTLY_DISPOSITIONS_DIRECTORY: root,
        NIGHTLY_STATE_COMMIT: require('./git-store.cjs').gitStore(initial).base } });
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).written, true);
    const state = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(state.writes, 3);
    assert.deepEqual(state.files[`cleanup/${key}.json`].legs, { 'J3.a': { mayHaveLaunched: true, cleanup: 'complete' }, 'J3.b': { mayHaveLaunched: true, cleanup: 'complete' } });
});
