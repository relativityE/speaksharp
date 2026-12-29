'use strict';
// Cut (d): the nightly checkouts keep every commit and tree but fetch only HEAD's file contents (`filter: blob:none`), and
// never go shallow. Every leg proves `merge-base --is-ancestor served HEAD` and hashes `diff-tree served..HEAD`
// (same-run-ordinary-child.cjs inspectTestSource, hosted-j8-cli.cjs, hosted-ordinary-cli.cjs, reviewed-source-compatibility.cjs),
// so a depth-1 checkout would refuse every leg. The local-stack legs skip their second, exact-commit checkout in the nightly
// only, where the first checkout is already github.sha and dispatch_check proves commit_sha == github.sha first.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');

const WF = path.join(__dirname, '..', '..', '..', '..', '.github', 'workflows');
const read = f => fs.readFileSync(path.join(WF, f), 'utf8');

/** Every `actions/checkout` step's `with:` block, keyed by the job it sits in. */
function checkouts(text) {
    const out = [];
    let job = null;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const j = /^  ([a-z0-9][\w-]*):\s*$/.exec(lines[i]);
        if (j) { job = j[1]; continue; }
        const checkout = /^      - uses: actions\/checkout@([^\s#]+)(?:\s+#.*)?\s*$/.exec(lines[i]);
        if (!checkout) continue;
        assert.match(checkout[1], /^[0-9a-f]{40}$/, `${job}: checkout must use an immutable pin`);
        const body = [];
        for (let k = i + 1; k < lines.length && /^        \S|^          /.test(lines[k]); k++) body.push(lines[k]);
        out.push({ job, body: body.join('\n') });
    }
    return out;
}
const fullHistory = c => /^          fetch-depth: 0$/m.test(c.body);
/** Why a full-history nightly checkout is not cut (d)'s shape, or null. */
function historyFailure(c) {
    if (!fullHistory(c)) return `${c.job}: fetch-depth must stay 0`;
    if (!/^          filter: blob:none$/m.test(c.body)) return `${c.job}: needs filter: blob:none`;
    if (!/^          persist-credentials: false$/m.test(c.body)) return `${c.job}: must not persist credentials`;
    return null;
}
// The jobs whose legs (or the issuer) run the ancestry and diff-tree checks on their own checkout.
const EXPECTED = {
    'nightly-node.yml': ['preflight', 'reviewed-browser-issuer', 'trial-j1-e', 'coaching-j8'],
    'nightly-ordinary-journey.yml': ['ordinary', 'coaching'],
    'billing-local-stack-journey.yml': ['journey', 'deletion'],
};

test('every nightly checkout that runs the ancestry checks keeps full history with blob:none, and none is shallow', () => {
    for (const [file, jobs] of Object.entries(EXPECTED)) {
        const all = checkouts(read(file));
        const full = all.filter(fullHistory);
        assert.deepEqual(full.map(c => c.job), jobs, file);
        for (const c of full) assert.equal(historyFailure(c), null, `${file}: ${historyFailure(c)}`);
        for (const c of all) assert.doesNotMatch(c.body, /fetch-depth: [1-9]/, `${file}/${c.job}: never shallow`);
    }
});

test('negative controls: depth 1, a dropped filter or persisted credentials are each refused', () => {
    const text = read('nightly-ordinary-journey.yml');
    const [ordinary] = checkouts(text).filter(c => c.job === 'ordinary');
    assert.match(historyFailure({ ...ordinary, body: ordinary.body.replace('fetch-depth: 0', 'fetch-depth: 1') }), /fetch-depth must stay 0/);
    assert.match(historyFailure({ ...ordinary, body: ordinary.body.replace('          filter: blob:none\n', '') }), /blob:none/);
    assert.match(historyFailure({ ...ordinary, body: ordinary.body.replace('persist-credentials: false', 'persist-credentials: true') }), /credentials/);
    // A future immutable checkout pin must still be discovered and held to the same history checks.
    const repinned = text.replace(/actions\/checkout@[0-9a-f]{40}/g, `actions/checkout@${'e'.repeat(40)}`);
    assert.deepEqual(checkouts(repinned), checkouts(text));
    assert.throws(() => checkouts(text.replace(/actions\/checkout@[0-9a-f]{40}/, 'actions/checkout@v6')), /immutable pin/);
});

test('local stack: the exact-commit checkout is dispatch-only, after the check that commit_sha equals github.sha', () => {
    const text = read('billing-local-stack-journey.yml');
    for (const job of ['journey', 'deletion']) {
        const start = text.indexOf(`\n  ${job}:\n`);
        const rest = text.slice(start + 1);
        const body = rest.slice(0, rest.search(/\n  [a-z0-9][\w-]*:\n/) + 1 || undefined);
        const second = body.indexOf("        with:\n          ref: ${{ inputs.commit_sha }}\n");
        assert.ok(second > 0, job);
        assert.ok(body.slice(0, second).endsWith("      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n        if: ${{ inputs.nightly_sandbox_scope == '' }}\n"), job);
        const check = body.indexOf('        id: dispatch_check\n');
        assert.ok(check > 0 && check < second, `${job}: dispatch_check runs first`);
        assert.ok(body.slice(check, second).includes('[ "$REQUESTED_SHA" = "$DISPATCHED_SHA" ]'), job);
        assert.ok(body.slice(check, second).includes('DISPATCHED_SHA: ${{ github.sha }}'), job);
        // The nightly's own first checkout is github.sha, nightly scope only.
        assert.ok(body.indexOf("      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n        if: ${{ inputs.nightly_sandbox_scope != '' }}\n        with:\n          ref: ${{ github.sha }}\n") > 0, job);
    }
    assert.equal(text.match(/^          ref: \$\{\{ inputs\.commit_sha \}\}$/gm).length, 2);
});

// ---- Real git: the leg's own source proof on a blob:none partial clone and on a depth-1 clone ----
const { inspectTestSource } = require('../same-run-ordinary-child.cjs');
const { readReviewedSourcePair } = require('../reviewed-source-compatibility.cjs');

function gitFixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-partial-'));
    const src = path.join(dir, 'src');
    const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    fs.mkdirSync(src);
    g(src, 'init', '-q');
    g(src, 'config', 'user.email', 'n@example.invalid'); g(src, 'config', 'user.name', 'n');
    g(src, 'config', 'uploadpack.allowFilter', 'true');
    for (let i = 1; i <= 3; i++) {
        fs.writeFileSync(path.join(src, 'spec.txt'), `v${i}\n`);
        g(src, 'add', '.'); g(src, 'commit', '-qm', `c${i}`);
    }
    const served = g(src, 'rev-parse', 'HEAD~2');
    const head = g(src, 'rev-parse', 'HEAD');
    const clone = (name, ...flags) => {
        const to = path.join(dir, name);
        g(dir, 'clone', '-q', '--no-local', ...flags, `file://${src}`, to);
        return to;
    };
    return { dir, served, head, clone, g };
}

test('a blob:none clone passes the leg source proof exactly as a full clone does; a depth-1 clone is refused', () => {
    const f = gitFixture();
    try {
        const full = inspectTestSource({ cwd: f.clone('full'), servedSha: f.served, sourceSha: f.head });
        const partialDir = f.clone('partial', '--filter=blob:none');
        assert.equal(f.g(partialDir, 'config', 'remote.origin.partialclonefilter'), 'blob:none');
        const partial = inspectTestSource({ cwd: partialDir, servedSha: f.served, sourceSha: f.head });
        assert.deepEqual(partial, full, 'same ancestry proof and the same diff-tree digest');
        assert.deepEqual(readReviewedSourcePair({ cwd: partialDir, servedSha: f.served, currentSha: f.head, approvedSha: f.head }),
            readReviewedSourcePair({ cwd: path.join(f.dir, 'full'), servedSha: f.served, currentSha: f.head, approvedSha: f.head }));
        // Negative control: depth 1 has no served commit, so the ancestry check throws and the leg is refused.
        const shallow = f.clone('shallow', '--depth=1');
        assert.throws(() => inspectTestSource({ cwd: shallow, servedSha: f.served, sourceSha: f.head }));
        // An old blob is never silently empty: with no remote to fetch from (the checkout keeps no credentials), it fails closed.
        f.g(partialDir, 'remote', 'remove', 'origin');
        assert.throws(() => f.g(partialDir, 'show', `${f.served}:spec.txt`));
        assert.equal(f.g(partialDir, 'show', `${f.head}:spec.txt`), 'v3');
    } finally { fs.rmSync(f.dir, { recursive: true, force: true }); }
});
