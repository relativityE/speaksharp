#!/usr/bin/env node
/**
 * Proof for the draft-lane affected-test selector (scripts/lib/affectedTestSelection.mjs). Manual; not run in CI.
 *
 *   node scripts/ci-affected-tests-proof.mjs trace <dir> [--jobs 3]
 *     Runs every unit test file on its own under strace and records, per test file, every repository path its
 *     processes opened, executed, probed or listed (child processes included). Resumable. Needs strace (Linux).
 *     strace -y names the directory behind every fd, so a file opened relative to a directory handle is recorded
 *     under that directory; a path the trace cannot place makes that test's trace unusable (never reused).
 *     Each test is started through Vitest's own API by a small runner written to <dir>, not by `vitest run <file>`:
 *     that command first walks every test directory, which would put its listings in every trace and hide the test's.
 *     `check` then requires every trace to have used the suite's own resolved setup and run exactly its tests.
 *   node scripts/ci-affected-tests-proof.mjs check <dir>
 *     For every change a draft-lane pull request could make to one path (edit, delete, add), checks that the selector
 *     picks every test whose traced run depends on it: read, ran, probed or listed (traceCoverage). Nothing is excused
 *     for being common to most tests. Selection is a union over changed files, so a path-by-path pass covers any
 *     combination. Exits 1 and lists each miss, and exits 1 if any test is
 *     untraced, did not pass while traced, ran differently from the suite, or has a stale trace.
 *   node scripts/ci-affected-tests-proof.mjs pilot <dir> --affected <in.txt> --remaining <out.txt> --fresh <new dir>
 *     Draft lane only. Of the affected tests, handles the ones in REUSE_PILOT and writes the others to <out.txt> for
 *     the ordinary Vitest run. <dir>/<run id>-<attempt>/ holds the receipts that run made. A pilot test with a receipt
 *     that still holds (receiptRefusal) is reused and named with its source run; otherwise it runs once, traced, and
 *     that result counts. Only tests that ran and passed here leave a receipt in <new dir>; a reused one does not.
 *     If the tracer cannot run a test, the ordinary run takes it. Exits 3 if a pilot test fails.
 *
 * Ground truth is what the tests did on this checkout. A test that reads a file only on some branch of its code
 * that this run did not take is not covered. Each trace records a fingerprint of what it observed; `trace` retraces
 * any test whose fingerprint no longer matches, and `check` refuses to pass while any trace is stale.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyChanges } from './ci-change-scope.mjs';
import { PROOF_TRACE_FILTER, REUSE_PILOT, buildTestIndex, incompleteTrace, receiptRefusal, selectAffectedTests, setupOf, staleTraces, summariseTrace, traceCoverage, traceFingerprint } from './lib/affectedTestSelection.mjs';

const root = process.cwd();
/** Every test name in a file, in order, as Vitest reports it. */
const namesIn = (module) => [...module.children.allTests()].map((test) => test.fullName);
// Runs exactly one test file and records the setup and tests it ran with. Exit 0 only when that file ran, passed and left no unhandled error.
const RUN_ONE = `import { resolve } from 'node:path';
import { writeFileSync } from 'node:fs';
const setupOf = ${setupOf};
const namesIn = ${namesIn};
const [config, test, ran] = process.argv.slice(2);
const { createVitest } = await import(${JSON.stringify(pathToFileURL(join(root, 'node_modules/vitest/dist/node.js')).href)});
const vitest = await createVitest('test', { config, watch: false, run: true, coverage: { enabled: false }, reporters: [{}] });
const run = await vitest.runTestSpecifications([vitest.getRootProject().createSpecification(resolve(test))]);
writeFileSync(ran, JSON.stringify({ setup: setupOf(vitest.getRootProject()), tests: run.testModules.flatMap(namesIn) }));
const passed = run.testModules.length === 1 && run.testModules[0].ok() && run.unhandledErrors.length === 0;
await vitest.close();
process.exitCode = passed ? 0 : 1;
`;
// The same config by another path: Vitest lists the directory its config is in, to look for a workspace file.
const SAME_CONFIG = `export { default } from ${JSON.stringify(join(root, 'frontend/vitest.config.mjs'))};\n`;
const [command, dirArg, ...rest] = process.argv.slice(2);
if (!['trace', 'check', 'pilot'].includes(command) || !dirArg) {
    console.error('usage: node scripts/ci-affected-tests-proof.mjs trace|check|pilot <dir> [--jobs N] [--affected F --remaining F --fresh D]');
    process.exit(2);
}
const dir = resolve(dirArg);
mkdirSync(dir, { recursive: true });
const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const local = (path) => relative(root, path).split('\\').join('/');
// Source identity for trace fingerprints: file bytes (a directory reads as a fixed marker), or null if absent.
const io = {
    readBytes: (path) => { try { return statSync(join(root, path)).isFile() ? readFileSync(join(root, path)) : Buffer.from('<directory>'); } catch { return null; } },
    kindOf: (path) => { try { const s = statSync(join(root, path)); return s.isFile() ? 'file' : s.isDirectory() ? 'directory' : 'other'; } catch { return null; } },
    listDir: (path) => { try { return readdirSync(join(root, path)).sort(); } catch { return null; } },
    tracked: () => trackedFiles(),
};
const inRepo = (path) => path && !path.startsWith('..') && !path.startsWith('/') && !path.split('/').includes('node_modules') && !path.startsWith('.git/');

const trackedFiles = () => execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
/** Of these paths, the ones git ignores: a pull request cannot add them. */
function ignoredPaths(paths) {
    const run = spawnSync('git', ['check-ignore', '-z', '--stdin'], { cwd: root, encoding: 'utf8', input: paths.join('\0'), maxBuffer: 1 << 28 });
    if (run.status !== 0 && run.status !== 1) throw new Error(`git check-ignore failed: ${run.stderr}`);
    return new Set(run.stdout.split('\0').filter(Boolean));
}

async function withVitest(fn) {
    const { createVitest } = await import('vitest/node');
    const vitest = await createVitest('test', { config: 'frontend/vitest.config.mjs', watch: false, run: true, coverage: { enabled: false } });
    try { return await fn(vitest); } finally { await vitest.close(); }
}

async function trace() {
    const jobs = Number(rest[rest.indexOf('--jobs') + 1]) || 3;
    const tests = await withVitest(async (vitest) => (await vitest.specifications.globTestSpecifications()).map((spec) => local(spec.moduleId)));
    const saved = (test) => join(dir, `${sha1(test).slice(0, 16)}.json`);
    const current = (test) => existsSync(saved(test)) && staleTraces([JSON.parse(readFileSync(saved(test), 'utf8'))], io).length === 0;
    const pending = tests.filter((test) => !current(test));
    console.log(`${tests.length} test files, ${pending.length} to trace (missing or stale), ${jobs} at a time.`);
    let done = 0;
    const queue = [...pending];
    await Promise.all(Array.from({ length: jobs }, async () => {
        while (queue.length) {
            const test = queue.shift();
            writeFileSync(saved(test), JSON.stringify(await traceOne(test, { ...process.env, NODE_OPTIONS: '' })));
            if (++done % 25 === 0 || done === pending.length) console.log(`  traced ${done}/${pending.length}`);
        }
    }));
}

/** Runs one test file once under strace and returns its trace, the setup and tests it ran with, and its exit code. */
function traceOne(test, env) {
    const runner = join(dir, 'run-one.mjs'), config = join(dir, 'same.vitest.config.mjs');
    writeFileSync(runner, RUN_ONE);
    writeFileSync(config, SAME_CONFIG);
    return new Promise((resolveRun, reject) => {
        const id = sha1(test).slice(0, 16);
        const raw = join(dir, `${id}.strace`), ran = join(dir, `${id}.ran`);
        const child = spawn('strace', ['-f', '-qq', '-y', '-s', '4096', '-e', PROOF_TRACE_FILTER, '-o', raw,
            process.execPath, runner, config, test, ran],
        { cwd: root, stdio: 'ignore', env });
        child.on('error', reject);
        child.on('close', (code) => {
            if (!existsSync(raw)) { reject(new Error('no trace was written')); return; }
            const traced = summariseTrace(readFileSync(raw, 'utf8'), { root, test });
            const { setup = '', tests: names = [] } = existsSync(ran) ? JSON.parse(readFileSync(ran, 'utf8')) : {};
            rmSync(ran, { force: true });
            const summary = { ...traced, setup: sha1(setup), names, exitCode: code, fingerprint: traceFingerprint(traced, io) };
            rmSync(raw, { force: true });
            resolveRun(summary);
        });
    });
}

async function pilot() {
    const option = (name) => rest[rest.indexOf(name) + 1];
    const affected = readFileSync(option('--affected'), 'utf8').split('\n').filter(Boolean);
    const fresh = resolve(option('--fresh'));
    const mine = affected.filter((test) => REUSE_PILOT.includes(test));
    const ordinary = affected.filter((test) => !mine.includes(test));
    const finish = () => writeFileSync(option('--remaining'), ordinary.map((test) => `${test}\n`).join(''));
    mkdirSync(fresh, { recursive: true });
    if (!mine.length) { finish(); console.log('Reuse pilot: no pilot test is affected by this change.'); return; }
    // The whole environment a pilot test sees, so nothing undeclared can change its result.
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'C.UTF-8', TZ: 'UTC', CI: 'true' };
    const { setup, names } = await withVitest(async (vitest) => {
        const specs = (await vitest.specifications.globTestSpecifications()).filter((spec) => mine.includes(local(spec.moduleId)));
        const modules = (await vitest.collectTests(specs)).testModules;
        return { setup: setupOf(vitest.getRootProject()), names: new Map(modules.map((module) => [local(module.moduleId), namesIn(module)])) };
    });
    const { ImageOS, ImageVersion, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, PILOT_PR, PILOT_HEAD_SHA } = process.env;
    const verifier = ['scripts/ci-affected-tests-proof.mjs', 'scripts/lib/affectedTestSelection.mjs', 'scripts/ci-build-trace.mjs'];
    const identity = { repository: GITHUB_REPOSITORY ?? '', 'pull request': PILOT_PR ?? '', verifier: sha1(verifier.map((path) => sha1(readFileSync(join(root, path)))).join()),
        'runner image': ImageOS && ImageVersion ? `${ImageOS}-${ImageVersion}` : '', node: `${process.version}-${process.arch}`,
        lockfile: sha1(readFileSync(join(root, 'pnpm-lock.yaml'))), setup: sha1(setup), environment: sha1(JSON.stringify(env)) };
    const source = { run: `${GITHUB_RUN_ID ?? ''}-${GITHUB_RUN_ATTEMPT ?? ''}`, head: PILOT_HEAD_SHA ?? '' };
    // <dir>/<run id>-<attempt>/ holds what that run supplied, newest run first.
    const producers = readdirSync(dir).filter((name) => /^\d+-\d+$/.test(name)).sort((a, b) => Number(b.split('-')[0]) - Number(a.split('-')[0]));
    const captures = process.env.PILOT_PROOF_CAPTURES === '3' ? 3 : 1;
    const count = { reused: 0, run: 0, failed: 0, ordinary: 0 };
    for (const test of mine) {
        const name = `${sha1(test).slice(0, 16)}.json`;
        let newest = null, held = null;
        for (const producer of producers) {
            let receipt = null;
            try { receipt = JSON.parse(readFileSync(join(dir, producer, name), 'utf8')); } catch { continue; }
            const why = receiptRefusal(receipt, { test, identity, names: names.get(test), io, producer });
            if (why === null) { held = receipt; break; }
            newest ??= why;
        }
        const refusal = newest ?? 'no receipt from an earlier run';
        if (held) { count.reused++; console.log(`REUSED ${test}: ran and passed in run ${held.source.run} at ${held.source.head}; nothing it depends on changed`); continue; }
        // strace now and then cannot read one call of a thread that is exiting. That trace never gives a receipt: a draft
        // runs the test once and the next run repeats it. Only the Linux proof may capture a passing test again.
        let ran = null;
        for (let capture = 1; ; capture++) {
            try { ran = await traceOne(test, env); } catch { ran = null; /* the tracer could not start */ }
            if (capture >= captures || ran?.exitCode !== 0 || !ran.unresolved.length) break;
            console.log(`TRACED AGAIN ${test}: capture ${capture} of ${captures} passed, but ${incompleteTrace(ran)}`);
        }
        // No recorded tests: the tracer or its runner stopped before the test did. The ordinary run decides.
        if (!ran?.names.length) { ordinary.push(test); count.ordinary++; console.log(`NOT TRACED ${test}: the ordinary run takes it (${refusal})`); continue; }
        count.run++;
        console.log(`RAN ${test}: ${ran.exitCode === 0 ? 'passed' : 'FAILED'} (${refusal})`);
        if (ran.exitCode !== 0) { count.failed++; continue; }
        // A pass this run could not reuse itself would never be reused, so it is not kept, and says why at once.
        const made = { ...ran, identity, source };
        const unusable = receiptRefusal(made, { test, identity, names: names.get(test), io, producer: source.run });
        if (unusable === null) writeFileSync(join(fresh, name), JSON.stringify(made));
        else console.log(`NO RECEIPT ${test}: ${unusable}`);
    }
    finish();
    console.log(`Reuse pilot: ${count.reused} reused, ${count.run} run and traced, ${count.ordinary} left to the ordinary run, ${count.failed} failed.`);
    if (count.failed) process.exitCode = 3;
}

async function check() {
    const traces = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
    const { specs, triggers, setup, projects, listed: ciTests } = await withVitest(async (vitest) => {
        const out = [];
        const modules = (await vitest.collectTests(await vitest.specifications.globTestSpecifications())).testModules;
        for (const spec of await vitest.specifications.globTestSpecifications()) {
            out.push({ file: local(spec.moduleId), deps: [...await vitest.specifications.getTestDependencies(spec)].map(local).filter(inRepo) });
        }
        const wholeSuite = new Set();
        for (const project of vitest.projects) {
            for (const setupFile of project.config.setupFiles || []) {
                wholeSuite.add(local(setupFile));
                for (const dep of await vitest.specifications.getTestDependencies({ project, moduleId: setupFile })) if (inRepo(local(dep))) wholeSuite.add(local(dep));
            }
        }
        return { specs: out, triggers: wholeSuite, setup: sha1(setupOf(vitest.getRootProject())), projects: vitest.projects.length,
            listed: new Map(modules.map((module) => [local(module.moduleId), namesIn(module)])) };
    });
    const different = traces.filter((t) => projects !== 1 || t.setup !== setup || !t.names?.length || JSON.stringify(t.names) !== JSON.stringify(ciTests.get(t.test))).map((t) => t.test);
    const failed = traces.filter((t) => t.exitCode !== 0).map((t) => t.test);
    const stale = staleTraces(traces, io);
    const unplaced = traces.filter((t) => t.unresolved?.length).map((t) => t.test);
    const traced = new Set(traces.map((t) => t.test));
    const untraced = specs.filter(({ file }) => !traced.has(file)).map(({ file }) => file);
    const readText = (path) => { try { return readFileSync(join(root, path), 'utf8'); } catch { return null; } };
    const index = buildTestIndex({ specs, readText });
    const tracked = trackedFiles();
    const select = (path) => {
        if (classifyChanges([path], { isDraft: true }).full_required) return 'it never reaches the draft lane (the full lane runs)';
        const result = selectAffectedTests({ changed: [path], index, wholeSuiteTriggers: triggers });
        return result.full ? 'a whole-suite trigger' : new Set(result.selected.keys());
    };
    const ignored = ignoredPaths([...new Set(traces.flatMap((t) => [...t.probes, ...t.lists]))].filter((path) => path !== '.'));
    const { misses, edited, added, listed, asksGit, wholeSuite, shared } = traceCoverage({ traces, tracked, ignored, select });
    console.log(`Traced ${traces.length} of ${specs.length} test files (${failed.length} did not pass).`);
    if (failed.length) console.log(`Did not pass, so its trace may have stopped early: ${failed.slice(0, 20).join(', ')}${failed.length > 20 ? ', ...' : ''}.`);
    console.log(`Same Vitest setup and same tests as the suite's own config: ${traces.length - different.length} of ${traces.length}.`);
    if (different.length) console.log(`Ran differently from the suite: ${different.length} (${different.slice(0, 5).join(', ')}${different.length > 5 ? ', ...' : ''}).`);
    if (untraced.length) console.log(`Not traced: ${untraced.length} (${untraced.slice(0, 5).join(', ')}${untraced.length > 5 ? ', ...' : ''}).`);
    if (unplaced.length) console.log(`Unusable (a path the trace could not place; fix the trace, never reused): ${unplaced.length} (${unplaced.slice(0, 5).join(', ')}${unplaced.length > 5 ? ', ...' : ''}).`);
    if (stale.length) console.log(`Stale or unusable (sources changed, an older trace format, or an unplaced path; rerun trace): ${stale.length} (${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ', ...' : ''}).`);
    console.log(`Checked ${edited} tracked files (edit or delete) and ${added} paths a pull request could add; ${listed} directories were listed and ${asksGit} tests ask git for the tracked files.`);
    for (const [why, count] of wholeSuite) console.log(`  every test runs for ${count}: ${why}.`);
    console.log(`Paths that 90% or more of the tests depend on: ${shared.byWholeSuite} covered because every test runs, ${shared.bySelection} covered because each of those tests is selected, ${shared.missed} missed.`);
    if (misses.length || untraced.length || stale.length || different.length || failed.length) {
        for (const { path, kind, missed } of misses.slice(0, 80)) console.log(`MISS ${kind} ${path}: ${missed.length} (${missed.slice(0, 5).join(', ')}${missed.length > 5 ? ', ...' : ''})`);
        console.log(`RESULT: INCOMPLETE. ${misses.length} path(s) with a test the selector would skip.`);
        process.exit(1);
    }
    console.log('RESULT: PASS. For every one of those changes, every test that read, ran, probed or listed the path is selected.');
}

await { trace, check, pilot }[command]();
