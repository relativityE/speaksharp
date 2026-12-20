// #2034: the shard-3 onTaskUpdate diagnostics must observe only. These tests prove that real failures still fail
// the run with the diagnostics active, that the diagnostics record what they claim, and that they are wired to
// unit shard 3 only and stay inert everywhere else.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { describe, test } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workerDiag = path.join(root, 'scripts/diagnostics/vitest-worker-diagnostics.mjs');
const mainDiag = path.join(root, 'scripts/diagnostics/vitest-main-diagnostics.mjs');
const vitestEntry = path.join(root, 'node_modules/vitest/vitest.mjs');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const jsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

// Runs a tiny suite in a child Vitest (async: this worker's event loop is never blocked) with the diagnostics active.
async function runFixtureSuite(fixtures) {
  // Inside the repository (Vite serves only files under root) but in the git-ignored, never-collected test-support/.
  // A fresh checkout (CI) has no test-support/ yet, so create it first.
  fs.mkdirSync(path.join(root, 'test-support'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'test-support', 'diag2034-'));
  const diagDir = path.join(dir, 'out');
  try {
    for (const [name, body] of Object.entries(fixtures)) fs.writeFileSync(path.join(dir, name), body);
    const rel = path.relative(root, dir);
    fs.writeFileSync(path.join(dir, 'vitest.fixture.config.mjs'), `export default { test: {
      root: ${JSON.stringify(root)}, include: [${JSON.stringify(`${rel}/*.test.mjs`)}],
      setupFiles: [${JSON.stringify(workerDiag)}], pool: 'forks', watch: false } };\n`);
    const result = await promisify(execFile)(process.execPath, [
      vitestEntry, 'run', '--config', path.join(dir, 'vitest.fixture.config.mjs'), '--coverage.enabled=false',
      '--reporter=default', `--reporter=${mainDiag}`,
    ], { cwd: root, env: { ...process.env, VITEST_DIAG_DIR: diagDir, NO_COLOR: '1' }, timeout: 120_000 })
      .then((r) => ({ code: 0, out: r.stdout + r.stderr }), (e) => ({ code: e.code, out: `${e.stdout}${e.stderr}` }));
    const workers = fs.readdirSync(diagDir).filter((f) => f.startsWith('worker-')).flatMap((f) => jsonl(path.join(diagDir, f)));
    return { ...result, workers, main: jsonl(path.join(diagDir, 'main.jsonl')) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Long enough that Vitest's batched task updates are sent (and timed) before the file's afterAll.
const PASS = `import { test, expect } from 'vitest';\ntest('passes', async () => { await new Promise((r) => setTimeout(r, 300)); expect(1).toBe(1); });\n`;

describe('#2034 shard-3 diagnostics observe only', () => {
  test('a real assertion failure still fails the run, and the diagnostics record every file', async () => {
    const run = await runFixtureSuite({
      'pass.test.mjs': PASS,
      'fail.test.mjs': `import { test, expect } from 'vitest';\ntest('real assertion failure', () => { expect(1).toBe(2); });\n`,
    });
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, /real assertion failure/);
    const files = run.workers.filter((r) => r.kind === 'file').map((r) => path.basename(r.file)).sort();
    assert.deepEqual(files, ['fail.test.mjs', 'pass.test.mjs']);
    const passing = run.workers.find((r) => r.kind === 'file' && r.file.endsWith('pass.test.mjs'));
    assert.ok(passing.onTaskUpdate.calls > 0, 'worker-side onTaskUpdate round trips are timed');
    for (const r of run.workers.filter((w) => w.kind === 'file')) assert.equal(r.onTaskUpdate.rejected, 0);
    const finished = run.main.find((r) => r.kind === 'finished');
    assert.equal(finished.files, 2);
    assert.ok(finished.onTaskUpdate.calls > 0, 'main-side onTaskUpdate handling is timed');
  }, 150_000);

  test('an unhandled error still fails a run whose tests all pass, and main records it', async () => {
    const run = await runFixtureSuite({
      'unhandled.test.mjs': `import { test } from 'vitest';
test('assertions pass but an error escapes', async () => {
  setTimeout(() => { throw new Error('diag2034-unhandled-control'); }, 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
});\n`,
    });
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, /diag2034-unhandled-control/);
    const finished = run.main.find((r) => r.kind === 'finished');
    assert.ok(finished.unhandledErrors.some((m) => m.includes('diag2034-unhandled-control')));
  }, 150_000);

  test('wiring: shard 3 only, inert unless VITEST_DIAG_DIR is set, no timeout or fork change', () => {
    const ci = read('.github/workflows/ci.yml');
    assert.match(ci, /VITEST_DIAG_DIR: \$\{\{ matrix\.shard == 3 && format\('\{0\}\/diag-2034', runner\.temp\) \|\| '' \}\}/);
    assert.equal((ci.match(/VITEST_DIAG_DIR/g) ?? []).length, 2, 'set in one place (plus its comment)');
    for (const step of ['Start Shard-3 Host Pressure Sampler (#2034)', 'Stop Shard-3 Host Pressure Sampler (#2034)', 'Upload Shard-3 Diagnostics (#2034)']) {
      const block = ci.slice(ci.indexOf(`- name: ${step}`), ci.indexOf(`- name: ${step}`) + 400);
      assert.match(block, /if: (always\(\) && )?matrix\.shard == 3\n/, step);
    }
    assert.match(ci, /VITEST_MAX_FORKS: '2'\n\s+# #2034/);
    assert.match(read('frontend/vitest.config.mjs'), /\.\.\.\(process\.env\.VITEST_DIAG_DIR \? \[path\.resolve\(__dirname, '\.\.\/scripts\/diagnostics\/vitest-worker-diagnostics\.mjs'\)\] : \[\]\)/);
    assert.match(read('frontend/vitest.config.mjs'), /testTimeout: 30000,\n\s+hookTimeout: 10000,\n\s+teardownTimeout: 15000,/);
    assert.match(read('scripts/test-audit.sh'), /\$\{VITEST_DIAG_DIR:\+--reporter=\.\/scripts\/diagnostics\/vitest-main-diagnostics\.mjs\}/);
  });

  test('fix: testExecutionEvidence hands the event loop a full turn after every test', () => {
    // On CI its synchronous tests ran ~37 s (run 47127386865) without the worker reading an onTaskUpdate reply;
    // the failing run's file took 88 s. Removing this yield brings back the 60 s RPC timeout risk.
    assert.match(read('tests/unit/testExecutionEvidence.test.js'),
      /\nframework\.afterEach\(\(\)=>new Promise\(resolve=>setImmediate\(\(\)=>setImmediate\(resolve\)\)\)\);\n/);
  });
});
