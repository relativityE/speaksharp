// Draft-lane affected-test selection: tests that read changed files at run time must be selected, not only
// tests that import them (`vitest related` saw imports only).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseTrace } from '../../scripts/ci-build-trace.mjs';
import {
    ALWAYS_RUN, buildTestIndex, namedScripts, referenceTokens, rejoinPathPieces, selectAffectedTests, stringLiterals,
    REUSE_PILOT, TRACE_PARSER, receiptRefusal, setupOf, staleTraces, summariseTrace, traceCoverage, traceFingerprint,
} from '../../scripts/lib/affectedTestSelection.mjs';

const ROOT = resolve(__dirname, '../..');

// A tiny repository: file path -> text, and tests with their local imports.
function pick(files, tests, changed, wholeSuiteTriggers) {
    const readText = (path) => (path in files ? files[path] : null);
    const index = buildTestIndex({ specs: tests, readText });
    const result = selectAffectedTests({ changed, index, wholeSuiteTriggers });
    return result.full ? result : { full: false, tests: [...result.selected.keys()].sort(), selected: result.selected };
}

describe('draft-lane affected-test selection', () => {
    it('selects a test that imports the changed file, as vitest related did', () => {
        const r = pick({ 'tests/a.test.js': '', 'src/lib.ts': '' }, [{ file: 'tests/a.test.js', deps: ['src/lib.ts'] }, { file: 'tests/b.test.js', deps: [] }], ['src/lib.ts']);
        expect(r.tests).toEqual(['tests/a.test.js']);
    });

    it('selects a test that reads a changed file by path, which the import graph cannot see', () => {
        const files = {
            'tests/unit/rwt.test.ts': "const cfg = readFileSync(resolve(ROOT, 'tools/cloud-test/harness/draft-adapters/progress-numeric.cjs'), 'utf8');",
            'tests/unit/other.test.ts': "import { x } from '../../frontend/src/x';",
        };
        const tests = [{ file: 'tests/unit/rwt.test.ts', deps: [] }, { file: 'tests/unit/other.test.ts', deps: [] }];
        expect(pick(files, tests, ['tools/cloud-test/harness/draft-adapters/progress-numeric.cjs']).tests).toEqual(['tests/unit/rwt.test.ts']);
    });

    it('selects a test that walks a directory above the changed file, however the path is written', () => {
        const files = {
            'tests/joined.test.js': "const dir = path.join(ROOT, 'tools', 'cloud-test', 'config');",
            'tests/listed.test.js': "const SCANNED_ROOTS = ['.github', 'scripts', 'backend', '.agent'];",
            'frontend/src/__tests__/relative.test.ts': "const src = resolve(__dirname, '../lib');",
            'tests/unrelated.test.js': "const f = 'tools/cloud-test/README.md';",
        };
        const tests = Object.keys(files).map((file) => ({ file, deps: [] }));
        expect(pick(files, tests, ['tools/cloud-test/config/runs/R10.json']).tests).toEqual(['tests/joined.test.js']);
        expect(pick(files, tests, ['backend/supabase/functions/x/index.ts']).tests).toEqual(['tests/listed.test.js']);
        expect(pick(files, tests, ['frontend/src/lib/digest.ts']).tests).toEqual(['frontend/src/__tests__/relative.test.ts']);
    });

    it('follows a script the test runs and selects the test when a file that script reads changes', () => {
        const files = {
            'tests/runner.test.js': "execFileSync(process.execPath, ['scripts/check-docs.mjs']);",
            'scripts/check-docs.mjs': "const prd = readFileSync('docs/PRD.md', 'utf8');",
        };
        const r = pick(files, [{ file: 'tests/runner.test.js', deps: [] }], ['docs/PRD.md']);
        expect(r.tests).toEqual(['tests/runner.test.js']);
        expect(pick(files, [{ file: 'tests/runner.test.js', deps: [] }], ['scripts/check-docs.mjs']).selected.get('tests/runner.test.js')).toMatch(/imports or runs/);
    });

    it('follows the import graph of a script the test runs, since the child process loads all of it', () => {
        const files = {
            'tests/child.test.js': "spawnSync(process.execPath, ['scripts/observe.mjs', '--flag']);",
            'scripts/observe.mjs': "import { evidence } from './lib/evidence.mjs';",
            'scripts/lib/evidence.mjs': "export const CONTRACT = resolve(here, '../../backend/fn/contract.json'); const scan = () => execFileSync('git', ['ls-files']);",
            'backend/fn/contract.json': '{}',
        };
        const tests = [{ file: 'tests/child.test.js', deps: [] }];
        expect(pick(files, tests, ['scripts/lib/evidence.mjs']).selected.get('tests/child.test.js')).toMatch(/imports or runs/);
        expect(pick(files, tests, ['backend/fn/contract.json']).tests).toEqual(['tests/child.test.js']);
        // A scan defined deep in that graph is not one the test runs, so it does not select the test for every change.
        expect(pick(files, tests, ['frontend/src/unrelated.ts']).tests).toEqual([]);
    });

    it('follows a module the test reads by a path joined onto a named directory', () => {
        const files = {
            'tests/tree.test.ts': "const SRC = path.join(ROOT, 'frontend/src'); const start = path.join(SRC, 'pages/SessionPage.tsx');",
            'frontend/src/pages/SessionPage.tsx': "import { Bar } from '@/components/Bar';",
            'frontend/src/components/Bar.tsx': "import pins from '../../../tests/fixtures/pins.json';",
            'tests/fixtures/pins.json': '{}',
        };
        const tests = [{ file: 'tests/tree.test.ts', deps: [] }];
        expect(pick(files, tests, ['frontend/src/components/Bar.tsx']).tests).toEqual(['tests/tree.test.ts']);
        expect(pick(files, tests, ['tests/fixtures/pins.json']).tests).toEqual(['tests/tree.test.ts']);
    });

    it('finds paths inside template literals and module specifiers written without an extension', () => {
        const files = {
            'tests/template.test.ts': "const written = `${spec}\n${src('tests/live/helpers/account.ts')}`;",
            'tests/mock.test.ts': "vi.mock('@/lib/supabaseClient', () => ({}));",
        };
        const tests = Object.keys(files).map((file) => ({ file, deps: [] }));
        expect(pick(files, tests, ['tests/live/helpers/account.ts']).tests).toEqual(['tests/template.test.ts']);
        expect(pick(files, tests, ['frontend/src/lib/supabaseClient.ts']).tests).toEqual(['tests/mock.test.ts']);
    });

    it('follows vi.importActual of a module the suite mocks, which the import graph leaves out', () => {
        const files = {
            'frontend/src/modes/__tests__/real.test.ts': "const actual = await vi.importActual<{ default: typeof Real }>(\n    '@/modes/Whisper');",
            'frontend/src/modes/Whisper.ts': "import { CONFIG } from '../config';",
            'frontend/src/config.ts': 'export const CONFIG = {};',
        };
        const tests = [{ file: 'frontend/src/modes/__tests__/real.test.ts', deps: [] }];
        expect(pick(files, tests, ['frontend/src/config.ts']).selected.get('frontend/src/modes/__tests__/real.test.ts')).toMatch(/imports or runs/);
    });

    it('selects a test that walks the tree from the repository root for any change', () => {
        const files = { 'tests/walk.test.js': 'const ROOT = process.cwd(); function walk(dir) { return readdirSync(dir); } const FILES = walk(ROOT);' };
        expect(pick(files, [{ file: 'tests/walk.test.js', deps: [] }], ['docs/anything.md']).selected.get('tests/walk.test.js')).toBe('reads every tracked file');
        // Defining a walker is not walking the root.
        const defined = { 'tests/defines.test.js': 'import { readdirSync } from "node:fs"; function walk(root) {} const walkDir = (root) => {}; walk(fixtureDir);' };
        expect(pick(defined, [{ file: 'tests/defines.test.js', deps: [] }], ['docs/anything.md']).tests).toEqual([]);
    });

    it('selects a test that enumerates every tracked file for any change', () => {
        const files = { 'tests/scan.test.js': "execFileSync('git', ['ls-files', '-z'])", 'tests/plain.test.js': '' };
        const tests = [{ file: 'tests/scan.test.js', deps: [] }, { file: 'tests/plain.test.js', deps: [] }];
        expect(pick(files, tests, ['anything/at/all.txt']).tests).toEqual(['tests/scan.test.js']);
    });

    it('does not select a test that names only a sibling of the changed file (negative control)', () => {
        const files = { 'tests/sibling.test.js': "readFileSync('frontend/src/components/A.tsx')" };
        expect(pick(files, [{ file: 'tests/sibling.test.js', deps: [] }], ['frontend/src/components/B.tsx']).tests).toEqual([]);
    });

    it('runs the whole suite when a file every test loads changes', () => {
        const r = pick({ 'tests/a.test.js': '' }, [{ file: 'tests/a.test.js', deps: [] }], ['frontend/tests/setup.ts'], new Set(['frontend/tests/setup.ts']));
        expect(r).toEqual({ full: true, reason: 'every test loads frontend/tests/setup.ts' });
    });

    it('always runs the documentation contracts, which follow doc links to any file', () => {
        const files = Object.fromEntries(ALWAYS_RUN.map((file) => [file, '']));
        const tests = ALWAYS_RUN.map((file) => ({ file, deps: [] }));
        expect(pick(files, tests, ['frontend/src/components/session/StatusNotificationBar.tsx']).tests).toEqual([...ALWAYS_RUN].sort());
        for (const file of ALWAYS_RUN) expect(readFileSync(join(ROOT, file), 'utf8').length).toBeGreaterThan(0);
    });

    it('builds tokens, literals and script paths the way the rules above rely on', () => {
        expect(referenceTokens('a/b/c.json')).toEqual({ names: ['c.json', 'a/b/c.json', 'b/c.json'], dirs: ['a', 'a/b'] });
        expect(rejoinPathPieces("join('a', 'b') + 'c/' + 'd'")).toBe("join('a/b') + 'c/d'");
        expect(stringLiterals("['x', 'y']")).toEqual(expect.arrayContaining(['x', 'y', 'x/y']));
        expect(namedScripts('tests/unit/t.test.js', ['../../scripts/a.mjs', 'scripts/b.py', 'not a path.js', '../../../outside.mjs', 'node_modules/vitest/vitest.mjs']))
            .toEqual(['scripts/a.mjs', 'scripts/b.py']);
        expect(referenceTokens('frontend/src/lib/x.ts').names).toEqual(expect.arrayContaining(['lib/x', 'src/lib/x']));
    });

    it('the CLI selects the whole suite when it cannot run, instead of skipping tests', () => {
        const dir = mkdtempSync(join(tmpdir(), 'affected-'));
        const out = join(dir, 'out.txt');
        writeFileSync(out, 'stale\n');
        execFileSync(process.execPath, ['scripts/ci-draft-affected-tests.mjs', join(dir, 'missing-changed-list.txt'), out], { cwd: ROOT, stdio: 'pipe' });
        expect(readFileSync(out, 'utf8')).toBe('FULL\n');
    });
});

describe('proof traces are only reused while their sources are unchanged', () => {
    const files = { 'tests/a.test.js': 'test body', 'src/dep.ts': 'v1', 'fixtures/data.json': '{}', 'fixtures/one.json': '1' };
    const io = {
        readBytes: (path) => (path in files ? Buffer.from(files[path]) : null),
        kindOf: (path) => (path in files ? 'file' : Object.keys(files).some((f) => f.startsWith(`${path}/`)) ? 'directory' : null),
        listDir: (dir) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)).sort(),
    };
    const summary = { test: 'tests/a.test.js', exitCode: 0, parser: TRACE_PARSER, unresolved: [], reads: ['src/dep.ts', 'tests/a.test.js'], execs: [], probes: ['fixtures/data.json', 'fixtures/missing.json'], lists: ['fixtures'] };
    const load = () => import('../../scripts/lib/affectedTestSelection.mjs');

    it('flags a trace whose test, read dependency, probed path existence or listed directory changed, or that has no fingerprint', async () => {
        const { traceFingerprint, staleTraces } = await load();
        const recorded = { ...summary, fingerprint: traceFingerprint(summary, io) };
        const expectStale = (mutate, undo) => { mutate(); expect(staleTraces([recorded], io)).toEqual(['tests/a.test.js']); undo(); };
        expectStale(() => { files['src/dep.ts'] = 'v2'; }, () => { files['src/dep.ts'] = 'v1'; });
        expectStale(() => { files['tests/a.test.js'] = 'test body + a new runtime read'; }, () => { files['tests/a.test.js'] = 'test body'; });
        expectStale(() => { files['fixtures/missing.json'] = 'now exists'; }, () => { delete files['fixtures/missing.json']; });
        expectStale(() => { files['fixtures/two.json'] = '2'; }, () => { delete files['fixtures/two.json']; });
        expect(staleTraces([{ ...summary }], io)).toEqual(['tests/a.test.js']);
    });

    it('negative control: an unchanged trace stays current, and a content-only change to a probed (not read) file does not invalidate it', async () => {
        const { traceFingerprint, staleTraces } = await load();
        const recorded = { ...summary, fingerprint: traceFingerprint(summary, io) };
        expect(staleTraces([recorded], io)).toEqual([]);
        files['fixtures/data.json'] = '{"changed":true}';
        expect(staleTraces([recorded], io)).toEqual([]);
        files['fixtures/data.json'] = '{}';
    });
});

// #8: a file opened relative to a directory handle belongs to that directory, not to the repository root.
describe('proof traces place every path by the fd or cwd it was relative to (strace -y)', () => {
    const ROOT_DIR = '/repo';
    const T = 'tests/unit/handle.test.js';
    // The folder-handle control: the process sits in B, opens a handle on A, and reads fixture.json through it.
    // A, B and the root each have their own fixture.json; only A's was read.
    const HANDLE_TRACE = [
        '100 openat(AT_FDCWD</repo/tests/fx/B>, "../A", O_RDONLY|O_NONBLOCK|O_CLOEXEC|O_DIRECTORY) = 3</repo/tests/fx/A>',
        '100 openat(3</repo/tests/fx/A>, "fixture.json", O_RDONLY|O_CLOEXEC) = 4</repo/tests/fx/A/fixture.json>',
        '100 newfstatat(4</repo/tests/fx/A/fixture.json>, "", {st_mode=S_IFREG|0644, st_size=2, ...}, AT_EMPTY_PATH) = 0',
        '100 +++ exited with 0 +++',
    ].join('\n');
    const fileSet = () => ({ [T]: 'test', 'tests/fx/A/fixture.json': 'A1', 'tests/fx/B/fixture.json': 'B1', 'fixture.json': 'root1' });
    const ioFor = (files) => ({
        // As the real reader does: a directory is present, with a fixed marker for bytes.
        readBytes: (path) => (path in files ? Buffer.from(files[path]) : ioFor(files).kindOf(path) ? Buffer.from('<directory>') : null),
        kindOf: (path) => (path in files ? 'file' : Object.keys(files).some((f) => f.startsWith(`${path}/`)) ? 'directory' : null),
        listDir: (dir) => Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).map((f) => f.slice(dir.length + 1)).sort(),
    });
    const record = (traceText, files) => {
        const traced = { ...summariseTrace(traceText, { root: ROOT_DIR, test: T }), exitCode: 0 };
        return { ...traced, fingerprint: traceFingerprint(traced, ioFor(files)) };
    };

    it('records the read under the handle\'s directory, not the cwd or the repository root', () => {
        const traced = summariseTrace(HANDLE_TRACE, { root: ROOT_DIR, test: T });
        expect(traced.unresolved).toEqual([]);
        expect(traced.parser).toBe(TRACE_PARSER);
        expect(traced.reads).toEqual(['tests/fx/A/fixture.json']);
        expect(traced.lists).toEqual(['tests/fx/A']);
        expect(traced.reads).not.toContain('fixture.json');
        expect(traced.reads).not.toContain('tests/fx/B/fixture.json');
    });

    it('a change to A/fixture.json alone makes the trace stale', () => {
        const files = fileSet();
        const recorded = record(HANDLE_TRACE, files);
        expect(staleTraces([recorded], ioFor(files))).toEqual([]);
        files['tests/fx/A/fixture.json'] = 'A2';
        expect(staleTraces([recorded], ioFor(files))).toEqual([T]);
    });

    it('negative control: changing B/fixture.json or the root fixture.json, which were not read, leaves it current', () => {
        const files = fileSet();
        const recorded = record(HANDLE_TRACE, files);
        files['tests/fx/B/fixture.json'] = 'B2';
        files['fixture.json'] = 'root2';
        expect(staleTraces([recorded], ioFor(files))).toEqual([]);
    });

    it('a probed file replaced by a directory of the same name makes the trace stale; an edit to it does not', () => {
        // retentionPolicyScan asks isDirectory() of every entry: a new directory is one it would have walked into.
        const probe = '100 statx(AT_FDCWD</repo>, "/repo/tests/fx/notes.txt", AT_STATX_SYNC_AS_STAT, STATX_ALL, {stx_mask=STATX_ALL, stx_mode=S_IFREG|0644, ...}) = 0';
        const files = { ...fileSet(), 'tests/fx/notes.txt': 'notes' };
        const recorded = record(probe, files);
        expect([recorded.unresolved, recorded.probes]).toEqual([[], ['tests/fx/notes.txt']]);
        files['tests/fx/notes.txt'] = 'edited';
        expect(staleTraces([recorded], ioFor(files))).toEqual([]);
        delete files['tests/fx/notes.txt'];
        files['tests/fx/notes.txt/source.sql'] = 'never read by the recorded run';
        expect(staleTraces([recorded], ioFor(files))).toEqual([T]);
    });

    it('refuses reuse when a relative path names an fd the trace did not decorate', () => {
        const undecorated = '100 openat(3, "fixture.json", O_RDONLY|O_CLOEXEC) = 4';
        const files = fileSet();
        const recorded = record(undecorated, files);
        expect(recorded.unresolved).toHaveLength(1);
        expect(recorded.reads).toEqual([]);
        // Even with a fingerprint that still matches, an unplaced path is never reused.
        expect(recorded.fingerprint).toBe(traceFingerprint(recorded, ioFor(files)));
        expect(staleTraces([recorded], ioFor(files))).toEqual([T]);
    });

    it('refuses a getdents64 on an undecorated fd and a decoration with escaped bytes', () => {
        expect(summariseTrace('100 getdents64(3, 0x55 /* 4 entries */, 32768) = 112', { root: ROOT_DIR, test: T }).unresolved).toHaveLength(1);
        expect(summariseTrace('100 openat(3</repo/caf\\303\\251>, "x.json", O_RDONLY) = 4', { root: ROOT_DIR, test: T }).unresolved).toHaveLength(1);
    });

    it('refuses a saved trace from the earlier root-joining parser, even with a matching fingerprint', () => {
        const files = fileSet();
        const legacy = { test: T, exitCode: 0, reads: ['fixture.json'], probes: [], lists: [], execs: [] };
        const saved = { ...legacy, fingerprint: traceFingerprint(legacy, ioFor(files)) };
        expect(staleTraces([saved], ioFor(files))).toEqual([T]);
    });

    it('resolves a call with no dirfd against the process\'s own cwd, and fails closed when that cwd is unknown', () => {
        const traced = summariseTrace([
            '200 openat(AT_FDCWD</repo/tests/fx/B>, "fixture.json", O_RDONLY) = 3</repo/tests/fx/B/fixture.json>',
            '200 access("../A/fixture.json", R_OK) = 0',
            '200 chdir("/repo") = 0',
            '200 access("fixture.json", R_OK) = 0',
            '201 access("fixture.json", R_OK) = 0',
        ].join('\n'), { root: ROOT_DIR, test: T });
        expect(traced.reads).toEqual(['tests/fx/B/fixture.json']);
        // '../A/fixture.json' from B also looked up B, which the `..` steps back out of.
        expect(traced.probes).toEqual(['tests/fx/A/fixture.json', 'tests/fx/B']);
        // After the chdir nothing names pid 200's new cwd, and pid 201 never named one: both fail closed.
        expect(traced.unresolved).toHaveLength(2);
    });

    it('rejoins a call strace split around another process\'s line', () => {
        const traced = summariseTrace([
            '300 openat(5</repo/tests/fx/A>, "fixture.json", O_RDONLY|O_CLOEXEC <unfinished ...>',
            '301 openat(AT_FDCWD</repo>, "fixture.json", O_RDONLY) = -1 ENOENT (No such file or directory)',
            '300 <... openat resumed>) = 6</repo/tests/fx/A/fixture.json>',
        ].join('\n'), { root: ROOT_DIR, test: T });
        expect(traced.unresolved).toEqual([]);
        expect(traced.reads).toEqual(['tests/fx/A/fixture.json']);
        expect(traced.probes).toEqual(['fixture.json']);
    });

    it('refuses a trace whose run did not pass, even when it placed every path', () => {
        const files = fileSet();
        const recorded = record(HANDLE_TRACE, files);
        expect(staleTraces([recorded], ioFor(files))).toEqual([]);
        expect(staleTraces([{ ...recorded, exitCode: 1 }], ioFor(files))).toEqual([T]);
        // A call strace could not read is never assumed harmless, even when its thread exited right after.
        const cut = record(`${HANDLE_TRACE}\n7 ????( <unfinished ...>\n7 +++ exited with 0 +++`, files);
        expect(cut.unresolved).toHaveLength(1);
        expect(staleTraces([cut], ioFor(files))).toEqual([T]);
        expect(staleTraces([{ ...recorded, exitCode: undefined }], ioFor(files))).toEqual([T]);
    });

    it('a saved pass stands in for a run only when its identity, tests, source run and every traced input still match', () => {
        const files = fileSet();
        const identity = { image: 'ubuntu24-1', node: 'v22-x64', lockfile: 'l', setup: 's', environment: 'e' };
        const now = { test: T, identity, names: ['a'], io: ioFor(files), producer: '1-1' };
        const receipt = { ...record(HANDLE_TRACE, files), identity, names: ['a'], source: { run: '1-1', head: 'a'.repeat(40) } };
        expect(receiptRefusal(receipt, now)).toBeNull();
        for (const key of Object.keys(identity)) {
            expect(receiptRefusal(receipt, { ...now, identity: { ...identity, [key]: 'other' } })).toBe(`different ${key}`);
            expect(receiptRefusal({ ...receipt, identity: { ...identity, [key]: '' } }, { ...now, identity: { ...identity, [key]: '' } })).toBe(`different ${key}`);
        }
        const refused = [null, { ...receipt, test: 'tests/other.test.js' }, { ...receipt, source: undefined }, { ...receipt, names: ['b'] },
            { ...receipt, connections: ['AF_INET port 443'] }, { ...receipt, connections: undefined }, { ...receipt, exitCode: 1 }, { ...receipt, unresolved: ['x'] },
            { ...receipt, parser: 'dirfd-v2' }];
        expect(refused.filter((value) => receiptRefusal(value, now) === null)).toEqual([]);
        // A reused result that a later run passes on is not that run's own.
        expect(receiptRefusal(receipt, { ...now, producer: '2-1' })).toBe('the receipt was not made by the run that supplied it');
        expect(receiptRefusal(receipt, { ...now, producer: '1-2' })).toBe('the receipt was not made by the run that supplied it');
        expect(receiptRefusal({ ...receipt, names: [] }, { ...now, names: [] })).toBe('different tests in the file');
        files['tests/fx/A/fixture.json'] = 'changed';
        expect(receiptRefusal(receipt, now)).toBe('an input changed');
        // An unusable trace names only fixed kinds and counts: no path, argument or text from the trace reaches a log.
        const secret = '/home/PRIVATE';
        const unresolved = [`openat relative to an fd or cwd that cannot be placed in 7: AT_FDCWD, "${secret}"`, `unreadable path in statx in 7: ${secret}`,
            `getdents64 on an undecorated fd in 7: ${secret}`, `unparsed call: openat(${secret}`, `unparsed call: ${secret}(`, `untraced call ${secret} in 7`,
            'unparsed call: ????() = ?', `unparsed line: ${secret}`, 'nested unfinished call in 7', 'orphan resume in 7', secret];
        expect(receiptRefusal({ ...receipt, unresolved }, now)).toBe('the trace is incomplete (11: openat 2, statx 1, getdents64 1, unparsed call 1, '
            + 'untraced call 1, unnamed call 1, unparsed line 1, nested unfinished call 1, orphan resume 1, unclassified 1)');
        expect(receiptRefusal({ ...receipt, exitCode: 1 }, now)).toBe('not a passing trace in the current format');
    });

    it('a traced connection is named, apart from the steps of a localhost lookup that no service can answer', () => {
        const reached = (address) => summariseTrace(`${HANDLE_TRACE}\n400 connect(20<socket:[7]>, ${address}, 28) = 0`, { root: '/repo', test: T }).connections;
        const lookup = ['{sa_family=AF_UNIX, sun_path="/var/run/nscd/socket"}', '{sa_family=AF_UNSPEC, sa_data="\\0\\0"}',
            '{sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("127.0.0.1")}',
            '{sa_family=AF_INET6, sin6_port=htons(0), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::1", &sin6_addr), sin6_scope_id=0}'];
        expect(lookup.flatMap(reached)).toEqual([]);
        expect(reached('{sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("127.0.0.1")}')).toEqual(['AF_INET port 443']);
        expect(reached('{sa_family=AF_INET6, sin6_port=htons(53), inet_pton(AF_INET6, "::1", &sin6_addr)}')).toEqual(['AF_INET6 port 53']);
        expect(reached('{sa_family=AF_INET, sin_port=htons(0), sin_addr=inet_addr("10.0.0.5")}')).toEqual(['AF_INET port 0']);
        expect(reached('{sa_family=AF_INET6, sin6_port=htons(0), inet_pton(AF_INET6, "2001:db8::1", &sin6_addr)}')).toEqual(['AF_INET6 port 0']);
        expect(reached('{sa_family=AF_INET, sin_addr=inet_addr("127.0.0.1")}')).toEqual(['AF_INET port unreadable']);
        expect(reached('{sa_family=AF_UNIX, sun_path="/tmp/other.sock"}')).toEqual(['AF_UNIX']);
        expect(reached('0x7ffd')).toEqual(['unreadable address']);
    });

    it('a setup ignores how results are printed, and nothing that can change them', () => {
        const project = (config) => ({ config: { api: { token: 'a' }, reporters: [['default', {}]], setupFiles: ['setup.ts'], ...config },
            vite: { config: { resolve: { alias: [] }, define: {}, plugins: [{ name: 'react' }] } } });
        expect(setupOf(project({ reporters: [{}], config: '/other/path', api: { token: 'b' } }))).toBe(setupOf(project({})));
        expect(setupOf(project({ setupFiles: [] }))).not.toBe(setupOf(project({})));
        expect(setupOf(project({ environment: 'node' }))).not.toBe(setupOf(project({})));
    });

    it('every pilot test exists and names no clock, random, environment or process input', () => {
        for (const test of REUSE_PILOT) expect(readFileSync(resolve(ROOT, test), 'utf8')).not.toMatch(/\bDate\b|Math\.random|process\.env|child_process|\bfetch\(|setTimeout|performance\./);
    });

    // A directory listed only through an fd, and an absent higher-priority input probed through the handle.
    const CONTROLS_TRACE = [
        '400 openat(AT_FDCWD</repo/tests/fx/B>, "../A", O_RDONLY|O_DIRECTORY) = 3</repo/tests/fx/A>',
        '400 getdents64(3</repo/tests/fx/A>, 0x55 /* 3 entries */, 32768) = 80',
        '400 openat(3</repo/tests/fx/A>, "../fixture.override.json", O_RDONLY|O_CLOEXEC) = -1 ENOENT (No such file or directory)',
        '400 openat(3</repo/tests/fx/A>, "fixture.json", O_RDONLY|O_CLOEXEC) = 4</repo/tests/fx/A/fixture.json>',
    ].join('\n');

    it('a new entry in a directory listed only through a handle makes the trace stale', () => {
        const files = fileSet();
        const recorded = record(CONTROLS_TRACE, files);
        expect(recorded.lists).toEqual(['tests/fx/A']);
        files['tests/fx/A/new.json'] = '{}';
        expect(staleTraces([recorded], ioFor(files))).toEqual([T]);
    });

    it('an absent higher-priority input probed through the handle makes the trace stale when it appears', () => {
        const files = fileSet();
        const recorded = record(CONTROLS_TRACE, files);
        expect(recorded.probes).toEqual(['tests/fx/A', 'tests/fx/B', 'tests/fx/fixture.override.json']);
        files['tests/fx/fixture.override.json'] = '{"dir":"override"}';
        expect(staleTraces([recorded], ioFor(files))).toEqual([T]);
    });

    it('places paths exactly as the build tracer decodes the same -y trace (decoding cross-check)', () => {
        const traced = summariseTrace(CONTROLS_TRACE, { root: ROOT_DIR, test: T });
        const build = parseTrace(CONTROLS_TRACE, { scratchRoots: [] });
        expect(build.problems).toEqual([]);
        const asRepo = (set) => [...set].map((path) => path.slice('/repo/'.length)).sort();
        expect(asRepo(build.observed)).toEqual([...new Set([...traced.reads, ...traced.probes, ...traced.lists])].sort());
        expect(asRepo(build.listed)).toEqual(traced.lists);
    });
});

// #8: the whole-selector check counts every change a pull request can make to a path a run depended on.
describe('the whole-selector check excuses nothing', () => {
    const tracked = ['a.test.js', 'b.test.js', 'data/one.json', 'only/last.json', 'setup.ts'];
    const trace = (test, over = {}) => ({ test, reads: [test], execs: [], probes: [], lists: [], index: false, ...over });
    const missesOf = (traces, picked = {}, ignored) => traceCoverage({
        traces, tracked, ignored, select: (path) => (path === 'setup.ts' ? 'a whole-suite trigger' : new Set([path, ...(picked[path] || [])])),
    });
    const paths = (result) => result.misses.map(({ path, missed }) => `${path}: ${missed.join(',')}`);

    it('reports each kind of dependency the selector would skip, however many tests share it', () => {
        const other = trace('b.test.js');
        expect(paths(missesOf([trace('a.test.js'), other]))).toEqual([]);
        expect(paths(missesOf([trace('a.test.js', { reads: ['data/one.json'] }), other]))).toEqual(['data/one.json: a.test.js']);
        // Listed: an entry deleted from it, a file added to it, and a directory added to it.
        expect(paths(missesOf([trace('a.test.js', { lists: ['data'] }), other]))).toEqual(
            ['data/one.json: a.test.js', 'data/zz-new-entry.txt: a.test.js', 'data/zz-new-dir/zz-new-entry.txt: a.test.js']);
        // The last file in a directory takes the directory with it, so the listing above it changes too.
        expect(paths(missesOf([trace('a.test.js', { lists: ['.'] }), other]))).toContain('only/last.json: a.test.js');
        // Looked for and not found: it matters when it is added, as a file or as a directory. Every test probing it is no excuse.
        const both = ['a.test.js', 'b.test.js'].map((test) => trace(test, { probes: ['override.json', 'setup.ts'] }));
        const shared = missesOf(both);
        expect(paths(shared)).toEqual(['override.json: a.test.js,b.test.js', 'override.json/zz-new-entry.txt: a.test.js,b.test.js']);
        expect(shared.shared).toEqual({ byWholeSuite: 1, bySelection: 0, missed: 2 });
        // Asked git for the tracked files: any edit, delete or add.
        expect(paths(missesOf([trace('a.test.js', { index: true }), other]))).toContain('data/one.json: a.test.js');
    });

    it('is satisfied by selection, by a whole-suite trigger, or by git ignoring the path', () => {
        const probing = [trace('a.test.js', { probes: ['override.json', 'setup.ts'] }), trace('b.test.js')];
        expect(paths(missesOf(probing, { 'override.json': ['a.test.js'], 'override.json/zz-new-entry.txt': ['a.test.js'] }))).toEqual([]);
        expect(paths(missesOf(probing, {}, new Set(['override.json'])))).toEqual([]);
    });

    it('the trace records the root listing and a read of git\'s index', () => {
        const traced = summariseTrace([
            '100 getdents64(3</repo>, 0x55 /* 9 entries */, 32768) = 200',
            '101 openat(AT_FDCWD</repo>, ".git/index", O_RDONLY) = 3</repo/.git/index>',
        ].join('\n'), { root: '/repo', test: 'a.test.js' });
        expect(traced).toMatchObject({ lists: ['.'], index: true, reads: [], unresolved: [] });
    });
});
