"use strict";
// The generated authority files are admitted by the REAL readers, end to end, for one manual full-once; every element
// the readers bind refuses when changed. Fixture SHAs and a fixture state root only — no production pin.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { FILES, buildNightlyAuthorityFiles, writeNightlyAuthorityFiles } = require('../make-nightly-authority-files.cjs');
const { verifyManualOccurrence } = require('../manual-occurrence.cjs');
const { prepareBrowserAuthority } = require('../make-browser-authority.cjs');
const { verifyStandingAdditionalWindow } = require('../standing-additional-window.cjs');
const { ordinaryBrowserCommand } = require('../ordinary-browser-command.cjs');

const sha = (c) => c.repeat(40);
const hash = (b) => createHash('sha256').update(b).digest('hex');
const repo = 'relativityE/speaksharp';
const workflow = '.github/workflows/nightly-node.yml';
const base = () => ({
    reviewedSource: { servedSha: sha('a'), sourceSha: sha('b'), gitDiffSha256: 'c'.repeat(64) },
    orchestrationSha: sha('d'), stateRoot: sha('e'), domain: 'fixture.example.test', actorId: 37, nonce: 'f'.repeat(64),
    notBefore: '2026-12-15T03:10:00Z', notAfter: '2026-12-15T04:10:00Z',
});

function admitManual(built, overrides = {}) {
    const manual = built.files.get(FILES.manual);
    const run = { id: 4242, run_attempt: 1, event: 'workflow_dispatch', status: 'in_progress', head_branch: 'main', head_sha: sha('d'),
        path: workflow, repository: { full_name: repo }, head_repository: { full_name: repo }, actor: { id: 37 }, triggering_actor: { id: 37 },
        created_at: '2026-12-15T03:12:00Z', ...overrides.run };
    return verifyManualOccurrence({
        binding: { repo, workflow, ref: 'refs/heads/main', refProtected: true, name: 'workflow_dispatch', attempt: 1, runId: '4242',
            checkoutSha: sha('d'), servedSha: sha('a') },
        run, inputs: { mode: 'full-once', approval_nonce: built.dispatch.approval_nonce, expected_release_sha: sha('a') },
        bytes: manual, digest: built.environment.NIGHTLY_MANUAL_APPROVAL_SHA256, now: Date.parse('2026-12-15T03:13:00Z'),
    });
}

async function admitBrowser(built, occurrence, pairsOverride) {
    const pairs = JSON.parse((pairsOverride ?? built.files.get(FILES.pairs)).toString('utf8'));
    const reviewedSource = { servedSha: pairs['J4.a'].servedSha, sourceSha: pairs['J4.a'].sourceSha, gitDiffSha256: pairs['J4.a'].gitDiffSha256 };
    return prepareBrowserAuthority({
        occurrence, servedSha: sha('a'), approvedPolicy: built.files.get(FILES.policy),
        approvedDigest: built.environment.NIGHTLY_REVIEWED_POLICY_SHA256,
        source: { servedSha: sha('a'), sourceSha: occurrence.sha, gitDiffSha256: '9'.repeat(64) }, reviewedSource,
        commandFor: ordinaryBrowserCommand,
        reviewedPairs: Object.fromEntries(Object.entries(pairs).map(([id, v]) => [id, Buffer.from(JSON.stringify(v))])),
        claim: async ({ policyDigest }) => ({ admitted: true, stateCommit: sha('7'), claim: { schema: 'speaksharp-nightly-claim/v1',
            slot: occurrence.slot, runId: occurrence.runId, attempt: 1, sourceSha: occurrence.sha, servedSha: sha('a'), policyDigest } }),
    });
}

test('POSITIVE: the four generated files admit one manual full-once through every real reader', async () => {
    const built = buildNightlyAuthorityFiles(base());
    assert.deepEqual([...built.files.keys()].sort(), Object.values(FILES).sort());
    const manual = admitManual(built);
    assert.equal(manual.admitted, true, manual.reason);
    assert.equal(manual.occurrence.slot, '2026-12-15T03:00:00Z');
    const scope = verifyStandingAdditionalWindow({ occurrence: manual.occurrence, servedSha: sha('a'),
        bytes: built.files.get(FILES.scope), digest: built.environment.NIGHTLY_ADDITIONAL_SCOPE_SHA256 });
    assert.equal(scope.admitted, true, scope.reason);
    assert.deepEqual(scope.policy.claudeGrantDigests, { 'J1.b': null, 'J3.b': null });
    const browser = await admitBrowser(built, manual.occurrence);
    assert.equal(browser.admitted, true, browser.reason);
    assert.equal(browser.files.size, 9);
    assert.equal(built.environment.NIGHTLY_REVIEWED_TEST_PAIRS_SHA256, hash(built.files.get(FILES.pairs)));
    assert.deepEqual(Object.keys(built.environment).sort(), ['NIGHTLY_ADDITIONAL_SCOPE_SHA256', 'NIGHTLY_MANUAL_APPROVAL_SHA256',
        'NIGHTLY_PARENT_ADMISSION', 'NIGHTLY_REVIEWED_POLICY_SHA256', 'NIGHTLY_REVIEWED_TEST_PAIRS_SHA256', 'NIGHTLY_RUN_OWNED_BROWSER']);
});

test('NEGATIVE: each reader refuses a changed element of the generated files', async () => {
    const built = buildNightlyAuthorityFiles(base());
    const occurrence = admitManual(built).occurrence;
    const pairs = JSON.parse(built.files.get(FILES.pairs).toString('utf8'));
    // A mixed source SHA, and a swapped pair, are refused by the browser reader.
    const mixed = { ...pairs, 'J6': { ...pairs.J6, sourceSha: sha('9') } };
    assert.equal((await admitBrowser(built, occurrence, Buffer.from(JSON.stringify(mixed)))).admitted, false);
    const swapped = { ...pairs, 'J5.b': pairs['J5.c'] };
    assert.equal((await admitBrowser(built, occurrence, Buffer.from(JSON.stringify(swapped)))).admitted, false);
    // A policy that lets the browser legs coach, or a digest that is not the committed bytes, is refused.
    const coaching = JSON.parse(built.files.get(FILES.policy).toString('utf8'));
    coaching.coachProvider = 'gemini';
    const coachingBytes = Buffer.from(JSON.stringify(coaching));
    assert.equal((await admitBrowser({ ...built, files: new Map([...built.files, [FILES.policy, coachingBytes]]),
        environment: { ...built.environment, NIGHTLY_REVIEWED_POLICY_SHA256: hash(coachingBytes) } }, occurrence)).admitted, false);
    assert.equal((await admitBrowser({ ...built, environment: { ...built.environment, NIGHTLY_REVIEWED_POLICY_SHA256: 'd'.repeat(64) } },
        occurrence)).admitted, false);
    // The one-slot scope refuses a different served build and a second slot.
    assert.equal(verifyStandingAdditionalWindow({ occurrence, servedSha: sha('9'), bytes: built.files.get(FILES.scope),
        digest: built.environment.NIGHTLY_ADDITIONAL_SCOPE_SHA256 }).admitted, false);
    const twoSlots = JSON.parse(built.files.get(FILES.scope).toString('utf8'));
    Object.assign(twoSlots, { lastSlot: '2026-12-16T03:00:00Z', maximumSlots: 2 });
    const twoBytes = Buffer.from(JSON.stringify(twoSlots));
    assert.equal(verifyStandingAdditionalWindow({ occurrence, servedSha: sha('a'), bytes: twoBytes, digest: hash(twoBytes) }).admitted, false);
    // The manual approval refuses another actor, a run outside the window, and a different nonce.
    assert.equal(admitManual(built, { run: { actor: { id: 38 }, triggering_actor: { id: 38 } } }).admitted, false);
    assert.equal(admitManual(built, { run: { created_at: '2026-12-15T04:20:00Z' } }).admitted, false);
    assert.equal(admitManual({ ...built, dispatch: { ...built.dispatch, approval_nonce: '1'.repeat(64) } }).admitted, false);
});

test('NEGATIVE: the generator refuses inputs its readers would reject, instead of emitting them', () => {
    for (const [name, change] of [
        ['window over one hour', { notAfter: '2026-12-15T04:11:00Z' }],
        ['window before 03:00 UTC', { notBefore: '2026-12-15T02:30:00Z', notAfter: '2026-12-15T03:20:00Z' }],
        ['window across two dates', { notBefore: '2026-12-15T23:30:00Z', notAfter: '2026-12-16T00:10:00Z' }],
        ['bad state root', { stateRoot: 'nightly-regression-state' }],
        ['bad domain', { domain: 'Not A Domain' }],
        ['bad nonce', { nonce: 'short' }],
        ['bad source', { reviewedSource: { ...base().reviewedSource, gitDiffSha256: 'x' } }],
        ['one Claude grant only', { claudeGrantDigests: { 'J1.b': 'a'.repeat(64), 'J3.b': null } }],
    ]) assert.throws(() => buildNightlyAuthorityFiles({ ...base(), ...change }), Error, name);
    // CONTROL: both Claude grants present is the other admitted shape.
    const withClaude = buildNightlyAuthorityFiles({ ...base(), claudeGrantDigests: { 'J1.b': 'a'.repeat(64), 'J3.b': 'b'.repeat(64) } });
    assert.deepEqual(JSON.parse(withClaude.files.get(FILES.scope).toString('utf8')).claudeGrantDigests, { 'J1.b': 'a'.repeat(64), 'J3.b': 'b'.repeat(64) });
});

test('writes only into a directory it creates: 0700 directory, 0600 files; existing, symlinked or relative paths refused', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-authority-'));
    try {
        const built = buildNightlyAuthorityFiles(base());
        const dir = path.join(root, 'authority');
        writeNightlyAuthorityFiles(dir, built);
        assert.deepEqual(fs.readdirSync(dir).sort(), Object.values(FILES).sort());
        assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
        for (const f of Object.values(FILES)) assert.equal(fs.statSync(path.join(dir, f)).mode & 0o777, 0o600, f);
        assert.equal(hash(fs.readFileSync(path.join(dir, FILES.pairs))), built.environment.NIGHTLY_REVIEWED_TEST_PAIRS_SHA256);
        // NEGATIVE: the same directory again (never overwrite reviewed bytes), and an EMPTY existing directory too.
        assert.throws(() => writeNightlyAuthorityFiles(dir, built), /output-dir-already-exists/);
        const empty = path.join(root, 'empty'); fs.mkdirSync(empty, { mode: 0o755 });
        assert.throws(() => writeNightlyAuthorityFiles(empty, built), /output-dir-already-exists/);
        assert.deepEqual(fs.readdirSync(empty), []);
        // NEGATIVE: a symlink to an empty directory, and a dangling symlink; nothing is written through either.
        const target = path.join(root, 'target'); fs.mkdirSync(target);
        const link = path.join(root, 'link'); fs.symlinkSync(target, link);
        assert.throws(() => writeNightlyAuthorityFiles(link, built), /output-dir-already-exists/);
        const dangling = path.join(root, 'dangling'); fs.symlinkSync(path.join(root, 'nowhere'), dangling);
        assert.throws(() => writeNightlyAuthorityFiles(dangling, built), /output-dir-already-exists/);
        assert.deepEqual(fs.readdirSync(target), []);
        assert.equal(fs.existsSync(path.join(root, 'nowhere')), false);
        assert.throws(() => writeNightlyAuthorityFiles('relative/dir', built), /output-dir-must-be-absolute/);
        assert.throws(() => writeNightlyAuthorityFiles(path.join(root, 'no-parent', 'x'), built), /output-dir-not-created/);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('CLI: the nonce never reaches stdout or stderr; it is written once, 0600, outside the authority directory', () => {
    const { execFileSync, spawnSync } = require('node:child_process');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'authority-cli-'));
    try {
        const repoDir = path.join(root, 'repo');
        fs.mkdirSync(repoDir);
        const git = (...a) => execFileSync('git', a, { cwd: repoDir, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        git('init', '-q'); git('config', 'user.email', 'fixture@example.test'); git('config', 'user.name', 'fixture');
        git('config', 'commit.gpgsign', 'false');
        fs.writeFileSync(path.join(repoDir, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-q', '-m', 'served');
        const served = git('rev-parse', 'HEAD');
        fs.writeFileSync(path.join(repoDir, 'b.txt'), 'b\n'); git('add', '.'); git('commit', '-q', '-m', 'source');
        const head = git('rev-parse', 'HEAD');
        const script = path.resolve(__dirname, '../make-nightly-authority-files.cjs');
        const out = path.join(root, 'authority'), dispatchOut = path.join(root, 'private', 'dispatch.json');
        fs.mkdirSync(path.dirname(dispatchOut), { mode: 0o700 });
        const argv = (extra = {}) => Object.entries({ served, 'approved-source': head, 'state-root': sha('e'), domain: 'fixture.example.test',
            'actor-id': '37', 'not-before': '2026-12-15T03:10:00Z', 'not-after': '2026-12-15T04:10:00Z', out, 'dispatch-out': dispatchOut, ...extra })
            .flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v]));
        const r = spawnSync(process.execPath, [script, ...argv()], { cwd: repoDir, encoding: 'utf8' });
        assert.equal(r.status, 0, r.stderr);
        const dispatch = JSON.parse(fs.readFileSync(dispatchOut, 'utf8'));
        // The private file is fed straight to `gh workflow run nightly-node.yml --json`, which rejects any key the
        // workflow does not declare; so its keys are exactly the workflow_dispatch inputs, and the slot stays public.
        const workflow = fs.readFileSync(path.resolve(__dirname, '../../../../.github/workflows/nightly-node.yml'), 'utf8');
        const inputsBlock = /workflow_dispatch:\n {4}inputs:\n((?: {6}.*\n)+)/.exec(workflow)[1];
        const declared = [...inputsBlock.matchAll(/^ {6}([a-z_]+):$/gm)].map((m) => m[1]).sort();
        assert.deepEqual(declared, ['approval_nonce', 'expected_release_sha', 'mode']);
        assert.deepEqual(Object.keys(dispatch).sort(), declared);
        assert.equal(dispatch.mode, 'full-once');
        assert.equal(dispatch.expected_release_sha, served);
        assert.match(dispatch.approval_nonce, /^[a-f0-9]{64}$/);
        assert.equal(r.stdout.includes(dispatch.approval_nonce), false);
        assert.equal(r.stderr.includes(dispatch.approval_nonce), false);
        assert.equal(fs.statSync(dispatchOut).mode & 0o777, 0o600);
        const summary = JSON.parse(r.stdout);
        assert.equal(summary.dispatch.approval_nonce, undefined);
        assert.equal(summary.dispatch.approval_nonce_file, dispatchOut);
        assert.equal(summary.slot, '2026-12-15T03:00:00Z');
        assert.deepEqual(fs.readdirSync(out).sort(), Object.values(FILES).sort()); // only the four reviewed files
        // The manual file binds that same nonce (its reader compares it), so it is the one committed copy.
        assert.equal(JSON.parse(fs.readFileSync(path.join(out, FILES.manual), 'utf8')).nonce, dispatch.approval_nonce);
        // NEGATIVE: an existing dispatch file, a relative path, a path inside the authority directory, or none at all.
        for (const [extra, why] of [[{ out: path.join(root, 'a2') }, /EEXIST/], [{ out: path.join(root, 'a3'), 'dispatch-out': 'rel.json' }, /dispatch-path-must-be-absolute/],
            [{ out: path.join(root, 'a4'), 'dispatch-out': path.join(root, 'a4', 'd.json') }, /dispatch-path-inside-authority-dir/],
            [{ out: path.join(root, 'a5'), 'dispatch-out': undefined }, /dispatch-path-must-be-absolute/]]) {
            const bad = spawnSync(process.execPath, [script, ...argv(extra)], { cwd: repoDir, encoding: 'utf8' });
            assert.notEqual(bad.status, 0);
            assert.match(bad.stderr, why);
            assert.equal(/[a-f0-9]{64}/.test(bad.stdout), false);
            assert.equal(fs.existsSync(extra.out), false, 'a refused run leaves no authority files');
        }
        for (const f of Object.values(FILES)) assert.equal(fs.statSync(path.join(out, f)).mode & 0o777, 0o600, f);
        // NEGATIVE: an existing (empty) authority directory or a symlink is refused BEFORE the dispatch file is written.
        const existing = path.join(root, 'existing'); fs.mkdirSync(existing);
        const linked = path.join(root, 'linked'); fs.symlinkSync(existing, linked);
        for (const [i, dirArg] of [existing, linked].entries()) {
            const privateFile = path.join(root, 'private', `d${i}.json`);
            const bad = spawnSync(process.execPath, [script, ...argv({ out: dirArg, 'dispatch-out': privateFile })], { cwd: repoDir, encoding: 'utf8' });
            assert.notEqual(bad.status, 0);
            assert.match(bad.stderr, /output-dir-already-exists/);
            assert.equal(fs.existsSync(privateFile), false);
            assert.deepEqual(fs.readdirSync(existing), []);
        }
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
