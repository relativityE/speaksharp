'use strict';
// The final always() step of every nightly child job. These tests cover what next-safe-cli.cjs adds on top of
// leg-proof.cjs: which disposition bytes it is willing to read, how it builds the job binding from the runner's
// environment, and that its output step appends exactly one answer and never fails.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { nextSafeFromEnv, readBounded } = require('../next-safe-cli.cjs');

const CLI = require.resolve('../next-safe-cli.cjs');
const O = 'a'.repeat(40), S = 'b'.repeat(40), RUN = '48964884535';
const B = { runId: RUN, attempt: 1, orchestrationSha: O, servedSha: S };
const coaching = { admitted: true, executed: true, qualification: 'nightly-only', stop: false, executedLegs: ['J1.a'],
    legs: { 'J1.a': 'FAIL', 'J1.b': 'HOLD', 'J1.c': 'HOLD', 'J1.d': 'HOLD' }, binding: B };
const ordinary = { qualification: 'nightly-only', admitted: true, executed: true, cleanup: 'verified',
    identity: { ...B, dispatchId: 'J4.a' }, legs: { 'J4.a': 'FAIL' } };
const sandbox = { schema: 'billing-local-stack-combined/v4', journey: 'conversion', release: O, stackRun: `billing-local-stack-${RUN}-1`,
    result: 'NOT_PROVEN', stackStopped: 'PASSED', stackDestroyed: 'PASSED', stripeFixturesRemoved: 'PASSED' };
const runnerEnv = { GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1', NIGHTLY_ORCHESTRATION_SHA: O, NIGHTLY_SERVED_SHA: S };

function withDir(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'next-safe-cli-'));
    try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const write = (dir, name, value) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
    return file;
};

test('readBounded returns the exact bytes of a single-link regular file of 1 to 8192 bytes', () => withDir(dir => {
    const small = write(dir, 'small.json', '{"a":1}');
    assert.deepEqual(readBounded(small), Buffer.from('{"a":1}'));
    const largest = write(dir, 'largest.bin', Buffer.alloc(8192, 0x61));
    assert.equal(readBounded(largest).length, 8192);
    assert.equal(readBounded(write(dir, 'one.bin', 'x')).toString(), 'x');
}));

test('readBounded refuses a relative or missing path', () => withDir(dir => {
    const file = write(dir, 'd.json', coaching);
    const relative = path.relative(process.cwd(), file);
    assert.ok(!path.isAbsolute(relative));
    assert.notEqual(fs.readFileSync(path.resolve(relative)).length, 0, 'the relative path names a readable file');
    assert.equal(readBounded(relative), null);
    assert.equal(readBounded(undefined), null);
    assert.equal(readBounded(null), null);
    assert.equal(readBounded(''), null);
    assert.equal(readBounded(path.join(dir, 'missing.json')), null);
}));

test('readBounded refuses an empty file and a file one byte over the bound', () => withDir(dir => {
    assert.equal(readBounded(write(dir, 'empty.json', '')), null);
    assert.equal(readBounded(write(dir, 'over.bin', Buffer.alloc(8193, 0x61))), null);
}));

test('readBounded refuses a symlink, even to a valid disposition, and a directory', () => withDir(dir => {
    const target = write(dir, 'd.json', coaching);
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(target, link);
    assert.notEqual(readBounded(target), null, 'the target itself is readable');
    assert.equal(readBounded(link), null);
    const sub = path.join(dir, 'sub');
    fs.mkdirSync(sub);
    assert.equal(readBounded(sub), null);
}));

test('readBounded refuses a file that has a second hard link', () => withDir(dir => {
    const file = write(dir, 'd.json', coaching);
    assert.notEqual(readBounded(file), null);
    fs.linkSync(file, path.join(dir, 'other-name.json'));
    assert.equal(fs.statSync(file).nlink, 2);
    assert.equal(readBounded(file), null);
}));

test('readBounded refuses a named pipe without waiting for a writer', () => withDir(dir => {
    const fifo = path.join(dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    // Without O_NONBLOCK this open would block until something wrote to the pipe, and the always() step would hang.
    assert.equal(readBounded(fifo), null);
}));

test('the binding comes from the runner environment and a proven coaching cleanup is safe', () => withDir(dir => {
    const file = write(dir, 'd.json', coaching);
    const env = { ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'failure'], env }),
        { nextSafe: true, reason: 'run-owned-cleanup-verified' });
    // The same bytes under another run id, build or dispatch are not this leg's proof.
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'failure'], env: { ...env, GITHUB_RUN_ID: '48964884536' } }),
        { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' });
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'failure'], env: { ...env, NIGHTLY_SERVED_SHA: 'c'.repeat(40) } }),
        { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' });
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'failure'], env: { ...env, NIGHTLY_COACHING_DISPATCH: 'J2' } }),
        { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' });
    // A disposition that does not prove cleanup stops the chain.
    const stopped = write(dir, 'stopped.json', { ...coaching, stop: true });
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', stopped, 'failure'], env }),
        { nextSafe: false, reason: 'run-owned-cleanup-unverified' });
}));

test('only the first attempt of a run with a complete binding is accepted', () => withDir(dir => {
    const file = write(dir, 'd.json', coaching);
    const env = { ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    const invalid = { nextSafe: false, reason: 'job-binding-invalid' };
    for (const changed of [
        { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_RUN_ATTEMPT: undefined }, { GITHUB_RUN_ATTEMPT: '01' },
        { GITHUB_RUN_ID: undefined }, { GITHUB_RUN_ID: '0' }, { NIGHTLY_ORCHESTRATION_SHA: undefined },
        { NIGHTLY_ORCHESTRATION_SHA: 'A'.repeat(40) }, { NIGHTLY_SERVED_SHA: 'not-a-sha' },
    ]) assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'success'], env: { ...env, ...changed } }), invalid, JSON.stringify(changed));
    // Coaching scoring is bound to the served build, so an unset or empty served sha is not a binding for it.
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'success'], env: { ...env, NIGHTLY_SERVED_SHA: undefined } }), invalid);
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'success'], env: { ...env, NIGHTLY_SERVED_SHA: '' } }), invalid);
}));

test('a journey dispatch wins over a coaching dispatch when both are set', () => withDir(dir => {
    const file = write(dir, 'd.json', ordinary);
    const env = { ...runnerEnv, NIGHTLY_JOURNEY_DISPATCH: 'J4.a', NIGHTLY_COACHING_DISPATCH: 'J1' };
    assert.deepEqual(nextSafeFromEnv({ argv: ['ordinary', file, 'failure'], env }),
        { nextSafe: true, reason: 'run-owned-cleanup-verified' });
    assert.deepEqual(nextSafeFromEnv({ argv: ['ordinary', file, 'failure'], env: { ...env, NIGHTLY_JOURNEY_DISPATCH: '' } }),
        { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' });
}));

test('a billing sandbox leg is bound to the journey the runner names', () => withDir(dir => {
    const file = write(dir, 'receipt.json', sandbox);
    const env = { GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1', NIGHTLY_ORCHESTRATION_SHA: O, NIGHTLY_SANDBOX_JOURNEY: 'conversion' };
    assert.deepEqual(nextSafeFromEnv({ argv: ['sandbox-billing', file, 'success'], env }),
        { nextSafe: true, reason: 'sandbox-teardown-verified' });
    for (const journey of [undefined, '', 'renewal'])
        assert.deepEqual(nextSafeFromEnv({ argv: ['sandbox-billing', file, 'success'], env: { ...env, NIGHTLY_SANDBOX_JOURNEY: journey } }),
            { nextSafe: false, reason: 'disposition-not-bound-to-this-leg' }, String(journey));
}));

test('a skipped step is safe without reading the file; a cancelled one stops even with proof', () => withDir(dir => {
    const env = { ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    const proof = write(dir, 'd.json', coaching);
    const opened = [];
    const openSync = fs.openSync;
    fs.openSync = (file, ...rest) => { opened.push(file); return openSync(file, ...rest); };
    try {
        for (const file of [path.join(dir, 'never-written.json'), 'relative.json', proof])
            assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'skipped'], env }),
                { nextSafe: true, reason: 'credentialed-step-not-started' });
    } finally { fs.openSync = openSync; }
    assert.deepEqual(opened, []);
    // The same spy sees the read when the step did run, so the empty list above is not a blind spot.
    fs.openSync = (file, ...rest) => { opened.push(file); return openSync(file, ...rest); };
    try { nextSafeFromEnv({ argv: ['coaching', proof, 'failure'], env }); } finally { fs.openSync = openSync; }
    assert.deepEqual(opened, [proof]);
    // Skipped does not excuse a binding that is not this run's first attempt.
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', proof, 'skipped'], env: { ...env, GITHUB_RUN_ATTEMPT: '2' } }),
        { nextSafe: false, reason: 'job-binding-invalid' });
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', proof, 'cancelled'], env }),
        { nextSafe: false, reason: 'test-step-cancelled' });
}));

test('valid bytes behind a link, a relative path or an oversized file are treated as missing', () => withDir(dir => {
    const env = { ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    const proof = write(dir, 'd.json', coaching);
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(proof, link);
    const padded = write(dir, 'padded.json', JSON.stringify(coaching) + ' '.repeat(8193));
    const missing = { nextSafe: false, reason: 'disposition-missing-or-malformed' };
    for (const file of [link, path.relative(process.cwd(), proof), padded, path.join(dir, 'missing.json')])
        assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', file, 'success'], env }), missing, file);
    assert.deepEqual(nextSafeFromEnv({ argv: ['coaching', write(dir, 'bad.json', '{"admitted":'), 'success'], env }), missing);
    assert.deepEqual(nextSafeFromEnv({ argv: ['nightly', proof, 'success'], env }), { nextSafe: false, reason: 'unknown-leg-kind' });
}));

test('the CLI appends one answer to GITHUB_OUTPUT, echoes it, and exits 0 on bad input', () => withDir(dir => {
    const out = write(dir, 'github-output', 'earlier_step=kept\n');
    const proof = write(dir, 'd.json', coaching);
    const env = { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    const safe = execFileSync(process.execPath, [CLI, 'coaching', proof, 'failure'], { env, encoding: 'utf8' });
    assert.equal(safe, 'next_safe=true\nnext_safe_reason=run-owned-cleanup-verified\n');
    assert.equal(fs.readFileSync(out, 'utf8'), 'earlier_step=kept\n' + safe);
    for (const argv of [[], ['coaching'], ['ordinary', proof, 'success'], ['coaching', proof, 'cancelled']]) {
        fs.writeFileSync(out, '');
        const r = spawnSync(process.execPath, [CLI, ...argv], { env, encoding: 'utf8' });
        assert.equal(r.status, 0, JSON.stringify(argv));
        assert.match(r.stdout, /^next_safe=false\nnext_safe_reason=[a-z-]+\n$/);
        assert.equal(fs.readFileSync(out, 'utf8'), r.stdout);
    }
}));

test('the CLI never writes a relative GITHUB_OUTPUT and still prints the answer', () => withDir(dir => {
    const proof = write(dir, 'd.json', coaching);
    const env = { PATH: process.env.PATH, GITHUB_OUTPUT: 'github-output', ...runnerEnv, NIGHTLY_COACHING_DISPATCH: 'J1' };
    const r = spawnSync(process.execPath, [CLI, 'coaching', proof, 'failure'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, 'next_safe=true\nnext_safe_reason=run-owned-cleanup-verified\n');
    assert.equal(fs.existsSync(path.join(dir, 'github-output')), false);
    const unset = spawnSync(process.execPath, [CLI, 'coaching', proof, 'failure'], { cwd: dir, env: { ...env, GITHUB_OUTPUT: undefined }, encoding: 'utf8' });
    assert.equal(unset.status, 0);
    assert.equal(unset.stdout, r.stdout);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['d.json']);
}));
