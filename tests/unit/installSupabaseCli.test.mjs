// Deterministic controls for scripts/ci/install-supabase-cli.mjs, the bounded installer that replaces the unbounded
// `supabase/setup-cli@v2` step in .github/workflows/db-contract-matrix.yml. No real network: a local HTTP
// server serves a fake CLI archive and can stall (headers and part of the body, then silence), fail with 5xx/404, or
// serve the wrong bytes. The workflow policy test proves the current unbounded setup path fails the bound, and that the
// proof steps cannot run unless the bounded installer succeeded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import { installSupabaseCli, downloadOnce, SUPABASE_CLI, DEFAULT_LIMITS } from '../../scripts/ci/install-supabase-cli.mjs';

const VERSION = '9.9.9';
const LIMITS = { attempts: 3, attemptTimeoutMs: 2_000, stallTimeoutMs: 150, backoffMs: 0 };

/** A fake CLI archive: `supabase --version` prints VERSION; a sibling `supabase-go` is extracted too. */
function fakeArchive() {
    const dir = mkdtempSync(join(tmpdir(), 'fake-cli-'));
    writeFileSync(join(dir, 'supabase'), `#!/bin/sh\necho ${VERSION}\n`);
    writeFileSync(join(dir, 'supabase-go'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(dir, 'supabase'), 0o755);
    chmodSync(join(dir, 'supabase-go'), 0o755);
    const archive = join(dir, 'cli.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', dir, 'supabase', 'supabase-go']);
    const bytes = readFileSync(archive);
    return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
const ARCHIVE = fakeArchive();

/** Serve one behaviour per request, in order; the last repeats. Records the request count. */
async function server(behaviours) {
    let n = 0;
    const open = new Set();
    const srv = http.createServer((req, res) => {
        const behaviour = behaviours[Math.min(n, behaviours.length - 1)];
        n += 1;
        open.add(res);
        res.on('close', () => open.delete(res));
        if (behaviour === 'ok') { res.writeHead(200, { 'content-length': ARCHIVE.bytes.length }); res.end(ARCHIVE.bytes); return; }
        if (behaviour === 'stall') { res.writeHead(200, { 'content-length': ARCHIVE.bytes.length }); res.write(ARCHIVE.bytes.subarray(0, 64)); return; }
        if (behaviour === 'wrong') { res.writeHead(200); res.end(Buffer.from('not the pinned archive')); return; }
        if (behaviour === 'stall503') { res.writeHead(503, { 'content-length': 1000 }); res.write('partial error body'); return; }
        res.writeHead(behaviour); res.end();
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${srv.address().port}/cli.tar.gz`;
    return { url, requests: () => n, openResponses: () => open.size,
        close: () => { for (const r of open) r.destroy(); return new Promise((resolve) => srv.close(resolve)); } };
}
const install = (url, overrides = {}) => installSupabaseCli({ url, sha256: ARCHIVE.sha256, version: VERSION,
    destDir: mkdtempSync(join(tmpdir(), 'cli-dest-')), limits: LIMITS, ...overrides });

test('a clean download installs the exact pinned CLI and reports its version', async () => {
    const s = await server(['ok']);
    try {
        const dir = await install(s.url);
        assert.equal(execFileSync(join(dir, 'supabase'), ['--version'], { encoding: 'utf8' }).trim(), VERSION);
        assert.equal(s.requests(), 1);
    } finally { await s.close(); }
});

test('a stalled download is aborted by the no-progress deadline (it does not wait for the job limit)', async () => {
    const s = await server(['stall']);
    try {
        const started = Date.now();
        await assert.rejects(downloadOnce(s.url, LIMITS), (e) => e.transient === true && /stalled: no bytes for 150 ms/.test(e.message));
        assert.ok(Date.now() - started < 1_500, 'aborted well inside the attempt deadline');
    } finally { await s.close(); }
});

test('CONTROL: the same stall leaves an unbounded download (the previous setup path) still waiting', async () => {
    const s = await server(['stall']);
    try {
        const unbounded = fetch(s.url).then(async (r) => { for await (const _chunk of r.body) { /* drain */ } return 'finished'; }).catch(() => 'aborted');
        const outcome = await Promise.race([unbounded, new Promise((resolve) => setTimeout(() => resolve('still waiting'), 1_000))]);
        assert.equal(outcome, 'still waiting');                   // nothing bounds it: on CI it ran until the 30-minute job limit
    } finally { await s.close(); }
});

test('stall then recover: a transient stall is retried and the clean retry installs', async () => {
    const s = await server(['stall', 'ok']);
    try {
        const dir = await install(s.url);
        assert.equal(execFileSync(join(dir, 'supabase'), ['--version'], { encoding: 'utf8' }).trim(), VERSION);
        assert.equal(s.requests(), 2);
    } finally { await s.close(); }
});

test('a persistent stall fails explicitly after the bounded attempts, within the bound', async () => {
    const s = await server(['stall']);
    try {
        const started = Date.now();
        await assert.rejects(install(s.url), /not installed after 3 attempt\(s\): download stalled/);
        assert.equal(s.requests(), 3);
        assert.ok(Date.now() - started < 3 * LIMITS.attemptTimeoutMs, 'never longer than the attempts allow');
    } finally { await s.close(); }
});

test('HTTP 5xx is retried; 404 is not (it cannot succeed on a retry)', async () => {
    const recovering = await server([503, 'ok']);
    try { await install(recovering.url); assert.equal(recovering.requests(), 2); } finally { await recovering.close(); }
    const missing = await server([404]);
    try {
        await assert.rejects(install(missing.url), /after 1 attempt\(s\): HTTP 404/);
        assert.equal(missing.requests(), 1);
    } finally { await missing.close(); }
});

test('Codex P2: a 5xx whose error body stalls is cancelled before the retry (no request left open to hold the step)', async () => {
    const s = await server(['stall503', 'ok']);
    try {
        await install(s.url);
        assert.equal(s.requests(), 2);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(s.openResponses(), 0, 'the stalled 503 response was cancelled, not left streaming');
    } finally { await s.close(); }
});

test('bytes that do not match the pinned digest are refused, never retried into acceptance', async () => {
    const s = await server(['wrong', 'ok']);
    try {
        await assert.rejects(install(s.url), /does not match the pinned/);
        assert.equal(s.requests(), 1);
    } finally { await s.close(); }
});

test('a binary reporting another version is refused', async () => {
    const s = await server(['ok']);
    try { await assert.rejects(install(s.url, { version: '2.101.0' }), /reports "9.9.9", pinned 2.101.0/); } finally { await s.close(); }
});

const matrixJobs = () => parse(readFileSync('.github/workflows/db-contract-matrix.yml', 'utf8')).jobs;
const archivedJobs = (file) => parse(readFileSync(`product_release/evidence/retained/workflow-contracts/${file}.yml`, 'utf8')).jobs;

function assertAccountClosureInstallerPolicy(job) {
    assert.ok(Array.isArray(job?.steps), 'the exact account_closure_proof job must still exist');
    assert.ok(!Object.hasOwn(job, 'continue-on-error'), 'a job-level waiver must not manufacture a passed proof');
    const steps = job.steps;
    assert.ok(steps.every(step => !String(step.uses ?? '').includes('supabase/setup-cli')),
        'unbounded Supabase CLI setup must not return to the account-closure proof job');
    const install = steps.findIndex(step => step.name === 'Install pinned Supabase CLI (bounded, verified)');
    const proofs = ['Prove native closure concurrency', 'Replay actual baseline and closure migration']
        .map(prefix => steps.findIndex(step => step.name?.startsWith(prefix)));
    assert.ok(install >= 0 && proofs.every(index => index > install), 'both proofs must follow the install in the same job');
    for (const index of [install, ...proofs]) {
        assert.ok(!Object.hasOwn(steps[index], 'if') && !Object.hasOwn(steps[index], 'continue-on-error'),
            'a failed install stops the job; no proof runs or passes');
    }
    assert.equal(steps[install].run, 'node scripts/ci/install-supabase-cli.mjs');
    assert.ok(Number.isInteger(steps[install]['timeout-minutes']) && steps[install]['timeout-minutes'] > 0,
        'the bounded install must have a positive step timeout');
    return steps[install]['timeout-minutes'];
}

test('the production pin and limits: exact version, digest and URL; the worst case fits inside the exact proof step bound', () => {
    assert.equal(SUPABASE_CLI.version, '2.101.0');
    assert.equal(SUPABASE_CLI.sha256, '285877ef9de845d76487772e0d36019a095ee28b527b9abbd6739eeba4d3dbf9');
    assert.equal(SUPABASE_CLI.url, 'https://github.com/supabase/cli/releases/download/v2.101.0/supabase_linux_amd64.tar.gz');
    const worstMs = DEFAULT_LIMITS.attempts * DEFAULT_LIMITS.attemptTimeoutMs
        + DEFAULT_LIMITS.backoffMs * (DEFAULT_LIMITS.attempts * (DEFAULT_LIMITS.attempts - 1)) / 2;
    const timeoutMinutes = assertAccountClosureInstallerPolicy(matrixJobs().account_closure_proof);
    assert.ok(worstMs + 60_000 <= timeoutMinutes * 60_000, 'retries finish (or fail explicitly) before the step timeout');
});

test('account-closure policy rejects unbounded setup or proof ordering and waiver regressions in its own job', () => {
    const job = matrixJobs().account_closure_proof;
    assertAccountClosureInstallerPolicy(job);
    const regression = structuredClone(job);
    regression.steps.unshift({ uses: 'supabase/setup-cli@v2' });
    assert.throws(() => assertAccountClosureInstallerPolicy(regression), /unbounded Supabase CLI setup/);
    const reordered = structuredClone(job);
    const proof = reordered.steps.findIndex(step => step.name?.startsWith('Prove native closure concurrency'));
    reordered.steps.unshift(reordered.steps.splice(proof, 1)[0]);
    assert.throws(() => assertAccountClosureInstallerPolicy(reordered), /both proofs must follow/);
    const waived = structuredClone(job);
    waived.steps.find(step => step.name?.startsWith('Replay actual baseline and closure migration'))['continue-on-error'] = true;
    assert.throws(() => assertAccountClosureInstallerPolicy(waived), /failed install stops the job/);
});

test('sibling installer policies remain independent: native PG16 journal, pinned disposable partial-apply', () => {
    const current = matrixJobs();
    const originalClosure = archivedJobs('account-closure-full-chain-proof');
    const originalPartial = archivedJobs('db-push-partial-apply-matrix').proof;
    assert.deepEqual(Object.keys(originalClosure), ['proof', 'save-journal-cleanup', 'run-owned-auth']);
    assertAccountClosureInstallerPolicy(originalClosure.proof);
    const journal = current['account_closure_save-journal-cleanup'].steps;
    const oldJournal = originalClosure['save-journal-cleanup'].steps;
    assert.deepEqual(journal.find(step => step.name === "Use the runner's native PostgreSQL 16 host binaries"),
        oldJournal.find(step => step.name === "Use the runner's native PostgreSQL 16 host binaries"));
    assert.ok(journal.every(step => !String(step.uses ?? '').includes('supabase/setup-cli')));
    const partial = current.partial_apply;
    const before = originalPartial.steps.find(step => step.uses === 'supabase/setup-cli@v2');
    const after = partial.steps.find(step => step.uses === 'supabase/setup-cli@afb1b15109756ea5cf9d8985a359d9095235ca2b');
    assert.deepEqual({ ...after, uses: before.uses }, before);
    assert.equal(after.with.version, '2.101.0');
    assert.equal(partial['timeout-minutes'], originalPartial['timeout-minutes']);
    assert.ok(partial.steps.indexOf(after) < partial.steps.findIndex(step => step.name?.startsWith('Start SSL-enabled disposable Postgres')));
});
