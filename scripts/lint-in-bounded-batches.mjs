import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const eslintBin = path.join(root, 'node_modules/eslint/bin/eslint.js');
const sourceRoot = path.join(root, 'frontend/src');
const sourceExtensions = new Set(['.js', '.jsx', '.ts', '.tsx']);
const ignoredDirectories = new Set(['dist', 'node_modules', 'playwright-report', 'test-results', 'html', 'public']);
const maxFilesPerBatch = 250;
const eslintOptions = ['--no-cache', '--report-unused-disable-directives', '--max-warnings', '0'];

// Batches are still bounded and still each a fresh ESLint process; LINT_CONCURRENCY only lets CI run up to that many at
// once (one batch peaks at about 1.7 GB, so 3 fit a 16 GB runner). Unset means 1: one batch at a time, as before.
// Every batch runs to the end, its output is printed whole and in batch order, and any failed batch fails the lint.
export function lintConcurrency(value) {
  if (value === undefined || value === '') return 1;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 4) throw new Error(`LINT_CONCURRENCY must be an integer from 1 to 4, got ${JSON.stringify(value)}`);
  return n;
}

function listSourceFiles(relativeDirectory = '') {
  const absoluteDirectory = path.join(sourceRoot, relativeDirectory);
  const files = [];

  for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && ignoredDirectories.has(entry.name)) continue;

    const relativePath = path.join(relativeDirectory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(relativePath));
    } else if (entry.isFile() && sourceExtensions.has(path.extname(entry.name))) {
      files.push(path.join('frontend/src', relativePath));
    }
  }

  return files.sort();
}

function eslintArgs(files) {
  return [eslintBin, ...files, ...eslintOptions];
}

function runEslint(label, files) {
  if (files.length === 0) return;

  console.log(`\n> eslint batch ${label} (${files.length} files)`);
  const result = spawnSync(process.execPath, eslintArgs(files), {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });

  if (result.error) throw result.error;
  if (result.signal) process.exit(1);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Every batch, in the order the sequential lint runs them: top-level source directories, then tests and edge functions. */
export function lintBatches() {
  const sourceGroups = new Map();
  for (const file of listSourceFiles()) {
    const relative = path.relative('frontend/src', file);
    const topLevel = relative.split(path.sep, 1)[0];
    const group = sourceGroups.get(topLevel) ?? [];
    group.push(file);
    sourceGroups.set(topLevel, group);
  }
  const batches = [];
  for (const [topLevel, files] of sourceGroups) {
    for (let offset = 0, batch = 1; offset < files.length; offset += maxFilesPerBatch, batch += 1) {
      batches.push({ label: `frontend/src/${topLevel} #${batch}`, files: files.slice(offset, offset + maxFilesPerBatch) });
    }
  }
  batches.push({ label: 'tests and edge functions', files: ['tests/**/*.{js,jsx,ts,tsx}', 'backend/supabase/functions/**/*.ts'] });
  return batches;
}

function runEslintBuffered(files) {
  return new Promise((resolve) => {
    const chunks = [];
    const child = spawn(process.execPath, eslintArgs(files), { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', (error) => resolve({ status: 1, signal: null, output: `${Buffer.concat(chunks)}${error.stack ?? error}\n` }));
    child.on('close', (status, signal) => resolve({ status, signal, output: Buffer.concat(chunks).toString() }));
  });
}

/** Run every batch with at most `limit` at once. Resolves to the process exit code: 0 only if every batch passed. */
export async function runBatchesConcurrently(batches, limit, run = runEslintBuffered, write = (text) => process.stdout.write(text)) {
  const results = new Array(batches.length);
  let next = 0, printed = 0;
  const flush = () => {
    while (printed < batches.length && results[printed]) {
      const { label, files } = batches[printed];
      const result = results[printed];
      write(`\n> eslint batch ${label} (${files.length} files)\n${result.output}`);
      if (result.status !== 0 || result.signal) write(`> eslint batch ${label} failed (${result.signal ?? `exit ${result.status}`})\n`);
      printed += 1;
    }
  };
  const worker = async () => {
    while (next < batches.length) {
      const index = next++;
      results[index] = batches[index].files.length ? await run(batches[index].files) : { status: 0, signal: null, output: '' };
      flush();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, batches.length) }, worker));
  flush();
  if (printed !== batches.length) return 1;
  const failed = results.find((r) => !r || r.signal || r.status !== 0);
  return failed ? (failed.status || 1) : 0;
}

async function main() {
  const limit = lintConcurrency(process.env.LINT_CONCURRENCY);
  const batches = lintBatches();
  if (limit === 1) {
    for (const { label, files } of batches) runEslint(label, files);
    return;
  }
  console.log(`> eslint: ${batches.length} bounded batches, up to ${limit} at once (LINT_CONCURRENCY)`);
  process.exit(await runBatchesConcurrently(batches, limit));
}

// Run main only when this file is the entry. import.meta.url is URL-encoded, so a raw `file://${argv[1]}` comparison is
// false from a path with a space, %, # or non-ASCII character, and `pnpm lint` would lint nothing and exit 0.
// Compare real filesystem paths instead.
const isEntry = () => Boolean(process.argv[1])
  && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(process.argv[1]));
if (isEntry()) await main();
