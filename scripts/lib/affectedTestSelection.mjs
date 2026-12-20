/**
 * Draft-lane affected-test selection (pure; no Vitest, no file system).
 *
 * `vitest related` picks only tests whose static import graph contains a changed file. Two thirds of this
 * repository's unit-test time is in tests that read files at run time instead (contracts over workflows, docs,
 * migrations, cloud-test config, scripts run with spawn), and the import graph cannot see those. A test is
 * therefore selected when ANY of these hold for a changed file, checked over the test, its local imports, and
 * the code files they name by path with those files' own local imports (one hop):
 *   1. it imports the changed file (vi.importActual and dynamic imports included), or names a code file (a script
 *      it runs, or a module it reads and follows) whose own import graph contains it;
 *   2. it enumerates the whole repository (git ls-files, ls-tree, grep, or a directory walk from the root);
 *   3. a string in it names the file: its basename, or any tail of its path;
 *   4. a string in it names a directory above the file, so it may list or walk that directory;
 *   5. it is an always-run test (documentation contracts follow links from docs to any file).
 * A change to anything every test loads (the setup files and what they import) selects the whole suite.
 * The CLI also selects the whole suite on any error. Over-selection is safe; under-selection is the failure.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { decodeString, splitCall } from '../ci-build-trace.mjs';

/** Documentation contracts: they read every doc and check each linked path, so any file can change their result. */
export const ALWAYS_RUN = Object.freeze([
    'tests/config/documentationContract.test.ts',
    'tests/deps/docs-integrity.test.js',
    'tests/release/tester-instructions.test.ts',
]);

/** Tests that enumerate every tracked file. */
export const REPO_WIDE = /^(?:git )?(?:ls-files|ls-tree|grep)\b|\bgit (?:ls-files|ls-tree|grep)\b/;

/** Tests that walk the tree from the repository root (no literal names the directory they list). */
export const ROOT_WALK = /(?<!function\s{0,4})\b(?:readdir(?:Sync)?|opendir(?:Sync)?|walk\w*|list\w*|collect\w*|scan\w*|find\w*|gather\w*)\(\s*(?:ROOT|REPO_ROOT|REPO|repoRoot|REPO_DIR|root|rootDir|ROOT_DIR|projectRoot|PROJECT_ROOT|process\.cwd\(\)|['"`]\.\/?['"`])\s*(?:,|\)(?!\s*(?:\{|=>|:)))|['"`]\*\*\//;

const LISTS = /\breaddir(?:Sync)?\b|\bopendir(?:Sync)?\b|\bglob(?:Sync)?\b|\bfast-glob\b/;

// Each quote kind is matched on its own, so a string inside a template literal's ${...} is still found.
const LITERALS = [/'([^'\n]{1,400})'/g, /"([^"\n]{1,400})"/g, /`([^`]{1,600})`/g];
const SCRIPT = /\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts|py|sh)$/;
const CODE = /\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts)$/;
const IMPORT = /(?:\bimport\s[^'"`;]*?\bfrom\s*|\bexport\s[^'"`;]*?\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bvi\.(?:mock|doMock|importActual|importMock)\s*(?:<[^;]{0,300}?>)?\s*\(\s*)['"]([^'"\n]+)['"]/g;
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.mjs'];

/** Rejoin path pieces written apart: path.join('a', 'b'), 'a/' + 'b', escaped backslashes. */
export function rejoinPathPieces(text) {
    let out = text.replace(/\\\\/g, '/');
    for (let i = 0; i < 4; i++) out = out.replace(/(['"`])\s*[,+]\s*(['"`])/g, '/');
    return out.replace(/([^:/])\/{2,}/g, '$1/');
}

/** Every quoted string in a source, as written and with split paths rejoined (a list of names stays a list). */
export function stringLiterals(text) {
    const out = new Set();
    for (const source of [text, rejoinPathPieces(text)]) for (const pattern of LITERALS) for (const m of source.matchAll(pattern)) out.add(m[1]);
    return [...out];
}

/**
 * Index one literal: every contiguous run of its path components (for names) and every tail (for directories).
 * A relative literal is also indexed as the repository path it resolves to from its own file.
 */
export function indexLiteral(literal, fromFile, runs, tails) {
    const add = (text) => {
        const parts = text.split('/').map((p) => p.replace(/^\$\{[^}]*\}$/, '')).filter((p) => p && p !== '.' && p !== '..');
        for (let i = 0; i < parts.length; i++) {
            for (let j = i + 1; j <= Math.min(parts.length, i + 12); j++) runs.add(parts.slice(i, j).join('/'));
            tails.add(parts.slice(i).join('/'));
        }
    };
    add(literal);
    if (fromFile && /^\.{1,2}(\/|$)/.test(literal)) {
        const resolved = posix.normalize(posix.join(posix.dirname(fromFile), literal));
        if (!resolved.startsWith('..')) add(resolved);
    }
}

/** What a source would contain if it referred to `file`: names (basename, path tails) and the directories above it. */
export function referenceTokens(file) {
    const parts = file.split('/');
    const names = new Set([parts.at(-1)]);
    for (let i = 0; i < parts.length - 1; i++) names.add(parts.slice(i).join('/'));
    // Module specifiers leave the extension off ('@/lib/client', '../x/y'), so a tail with a directory also counts without it.
    if (CODE.test(file)) for (let i = 0; i < parts.length - 1; i++) names.add(parts.slice(i).join('/').replace(CODE, ''));
    const dirs = [];
    for (let i = 1; i < parts.length; i++) dirs.push(parts.slice(0, i).join('/'));
    return { names: [...names], dirs };
}

/**
 * Repository paths of code files a source names (run with spawn, exec or node, or read and followed), resolved from
 * that source. With `exists`, a name that is not a repository path is also tried under each directory the same
 * source names, as path.join(SRC, 'pages/x.tsx') reads it.
 */
export function namedScripts(fromFile, literals, exists) {
    const out = [];
    const dirs = exists ? literals.filter((l) => !/\s/.test(l) && !/\.[A-Za-z0-9]+$/.test(l) && /^[\w.@/-]+$/.test(l) && !l.startsWith('.')) : [];
    for (const literal of literals) {
        if (!SCRIPT.test(literal) || /\s/.test(literal)) continue;
        const clean = literal.replace(/^\$\{[^}]*\}\//, '');
        const resolved = posix.normalize(clean.startsWith('.') ? posix.join(posix.dirname(fromFile), clean) : clean);
        if (resolved.startsWith('..') || resolved.split('/').includes('node_modules')) continue;
        if (!exists || exists(resolved)) { out.push(resolved); continue; }
        for (const dir of dirs) {
            const joined = posix.normalize(posix.join(dir, clean));
            if (!joined.startsWith('..') && !joined.split('/').includes('node_modules') && exists(joined)) out.push(joined);
        }
    }
    return out;
}

/**
 * Local modules a source imports (static, dynamic, require, vi.mock), resolved the way the test config resolves them:
 * relative to the source, and '@/' to frontend/src. Bare package names are skipped. `exists(path)` decides resolution.
 */
export function localImports(fromFile, text, exists) {
    const out = [];
    for (const m of text.matchAll(IMPORT)) {
        const spec = m[1];
        let base;
        if (spec.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
        else if (spec.startsWith('@/')) base = `frontend/src/${spec.slice(2)}`;
        else if (spec === '@') base = 'frontend/src';
        else continue;
        if (base.startsWith('..')) continue;
        const hit = RESOLVE_SUFFIXES.map((suffix) => base + suffix).find(exists);
        if (hit) out.push(hit);
    }
    return out;
}

/**
 * specs: [{ file, deps }] with repository-relative paths (deps = the test's local static imports).
 * readText(path) returns the file's text, or null when it does not exist.
 */
export function buildTestIndex({ specs, readText, hops = 1 }) {
    const texts = new Map();
    const textOf = (path) => { if (!texts.has(path)) texts.set(path, readText(path)); return texts.get(path); };
    const cache = new Map();
    const literalsOf = (path) => {
        if (!cache.has(path)) { const text = textOf(path); cache.set(path, text == null ? null : stringLiterals(text)); }
        return cache.get(path);
    };
    const exists = (path) => textOf(path) != null;
    // A named code file brings its whole local import graph: a script run as a child process loads it, and a test
    // that reads a module to follow its imports reads it.
    const closures = new Map();
    const closureOf = (start) => {
        if (closures.has(start)) return closures.get(start);
        const seen = new Set([start]);
        const queue = [start];
        while (queue.length) {
            const path = queue.pop();
            if (!CODE.test(path)) continue;
            for (const dep of localImports(path, textOf(path) || '', exists)) if (!seen.has(dep)) { seen.add(dep); queue.push(dep); }
        }
        closures.set(start, seen);
        return seen;
    };
    return specs.map(({ file, deps }) => {
        const corpus = new Set([file, ...deps]);
        // Whole-repository scans count only where the test runs them: the test, what it imports, and the scripts it
        // names. A module deep in a named script's import graph may define a scan the test never calls.
        const scanners = new Set(corpus);
        // Modules the import graph leaves out: vi.importActual of a module the suite mocks, and dynamic imports.
        for (const path of [file, ...deps]) {
            if (!CODE.test(path)) continue;
            for (const dep of localImports(path, textOf(path) || '', exists)) {
                if (!corpus.has(dep)) for (const member of closureOf(dep)) corpus.add(member);
            }
        }
        let frontier = [...corpus];
        for (let hop = 0; hop < hops; hop++) {
            const next = [];
            for (const path of frontier) {
                for (const script of namedScripts(path, literalsOf(path) || [], exists)) {
                    if (corpus.has(script) || !exists(script)) continue;
                    scanners.add(script);
                    for (const member of closureOf(script)) if (!corpus.has(member)) { corpus.add(member); next.push(member); }
                }
            }
            frontier = next;
        }
        const runs = new Set(), tails = new Set();
        let repoWide = false;
        for (const path of corpus) {
            const text = textOf(path) || '';
            const scans = scanners.has(path);
            if (scans && LISTS.test(text) && ROOT_WALK.test(text)) repoWide = true;
            for (const literal of literalsOf(path) || []) {
                indexLiteral(literal, path, runs, tails);
                if (scans && REPO_WIDE.test(literal)) repoWide = true;
            }
        }
        return { file, corpus, runs, tails, repoWide };
    });
}

/**
 * changed: repository-relative paths (added, modified and deleted). wholeSuiteTriggers: paths every test loads.
 * Returns { full: true, reason } or { full: false, selected: Map<test, reason> }.
 */
export function selectAffectedTests({ changed, index, wholeSuiteTriggers = new Set() }) {
    const trigger = changed.find((path) => wholeSuiteTriggers.has(path));
    if (trigger) return { full: true, reason: `every test loads ${trigger}` };
    const selected = new Map();
    const known = new Set(index.map(({ file }) => file));
    for (const test of ALWAYS_RUN) if (known.has(test)) selected.set(test, 'documentation contract (always runs)');
    for (const path of changed) {
        const { names, dirs } = referenceTokens(path);
        for (const { file, corpus, runs, tails, repoWide } of index) {
            if (selected.has(file)) continue;
            if (corpus.has(path)) selected.set(file, `imports or runs ${path}`);
            else if (repoWide) selected.set(file, 'reads every tracked file');
            else if (names.some((token) => runs.has(token))) selected.set(file, `names ${path}`);
            else if (dirs.some((dir) => tails.has(dir))) selected.set(file, `reads a directory above ${path}`);
        }
    }
    return { full: false, selected };
}

/**
 * Format of a per-test proof trace (scripts/ci-affected-tests-proof.mjs). A saved trace from any other parser is
 * never reused: the earlier parser joined every relative path onto the repository root, so a file opened through a
 * directory handle (`openat(3</repo/A>, "fixture.json")`) was recorded as `fixture.json` and a change to
 * `A/fixture.json` did not make the trace stale.
 */
export const TRACE_PARSER = 'dirfd-v4';

/** What the per-test proof traces (strace -e): every call summariseTrace understands, and the cwd changes it follows. */
export const PROOF_TRACE_FILTER = 'trace=openat,execve,getdents64,newfstatat,statx,access,faccessat2,chdir,fchdir,connect';

// The directory an fd names, from strace -y: `AT_FDCWD</cwd>` or `7</a/dir>`. A bare fd, a socket or pipe, or a
// decoration with escaped bytes cannot be placed, so it resolves to nothing and every use of it fails closed.
const fdPath = (arg) => {
    const path = /^(?:AT_FDCWD|\d+)<(.*)>$/s.exec(arg ?? '')?.[1] ?? null;
    return path !== null && path.startsWith('/') && /^[\x20-\x7e]*$/.test(path) && !path.includes('\\') ? path : null;
};
// Traced calls that name a path: [dirfd argument index, or null for the caller's cwd; path argument index].
const PATH_CALLS = {
    openat: [0, 1], newfstatat: [0, 1], statx: [0, 1], faccessat2: [0, 1], execve: [null, 0], access: [null, 0], chdir: [null, 0],
};

/**
 * Names what a connect() reached, or null when nothing could answer. Vite looks up `localhost` whenever it starts; to
 * order the two addresses, the C library connects a datagram socket to each on port 0 (no service has that port) and
 * resets it with AF_UNSPEC, and it first asks the name-service cache. Every other address, port 0 elsewhere included, is
 * a connection.
 */
export function connectionKind(address) {
    if (/^\{sa_family=AF_UNSPEC\b/.test(address) || /sun_path="\/(?:var\/)?run\/nscd\/socket"/.test(address)) return null;
    const family = /^\{sa_family=(AF_[A-Z0-9]+)/.exec(address)?.[1];
    if (family !== 'AF_INET' && family !== 'AF_INET6') return family ?? 'unreadable address';
    const port = /\bsin6?_port=htons\((\d+)\)/.exec(address)?.[1];
    const loopback = family === 'AF_INET'
        ? /\bsin_addr=inet_addr\("127\.0\.0\.1"\)(?:,|\})/.test(address)
        : /\binet_pton\(AF_INET6, "::1", &sin6_addr\)(?:,|\})/.test(address);
    return port === '0' && loopback ? null : `${family} port ${port ?? 'unreadable'}`;
}

/**
 * Summarise one test's `strace -f -qq -y` output into the repository paths it read, executed, probed or listed.
 * Every relative path is resolved against the directory its call was relative to: the dirfd's decoration for an
 * `*at` call, or the caller's cwd (taken from its AT_FDCWD decorations, per process and per chdir) otherwise.
 * Anything that cannot be placed that way (an undecorated fd, an unknown cwd, a line or call this cannot split) is
 * listed in `unresolved`, and a trace with any unresolved entry is never reused (staleTraces).
 */
export function summariseTrace(traceText, { root, test }) {
    const reads = new Set(), probes = new Set(), lists = new Set(), execs = new Set(), unresolved = [];
    const local = (path) => posix.relative(root, posix.normalize(path));
    const connections = new Set(); // what it connected to: an answer from there is not a traced input
    let index = false; // asked git for the tracked files (git ls-files and friends read .git/index)
    const inRepo = (path) => path && !path.startsWith('..') && !path.startsWith('/') && !path.split('/').includes('node_modules') && !path.startsWith('.git/') && path !== '.git';
    // Rejoin calls strace split across other processes' lines: `<unfinished ...>` then `<... name resumed>`.
    const calls = [], pending = new Map();
    for (const raw of traceText.split('\n')) {
        if (!raw) continue;
        const m = /^(\d+) +(.*)$/.exec(raw);
        if (!m) { unresolved.push(`unparsed line: ${raw.slice(0, 120)}`); continue; }
        const [, pid, rest] = m;
        if (rest.startsWith('+++ ') || rest.startsWith('--- ')) continue;
        if (rest.endsWith(' <unfinished ...>')) {
            if (pending.has(pid)) unresolved.push(`nested unfinished call in ${pid}`);
            pending.set(pid, rest.slice(0, -' <unfinished ...>'.length));
            continue;
        }
        const resumed = /^<\.\.\. ([a-z0-9_]+) resumed>(.*)$/.exec(rest);
        if (resumed) {
            const head = pending.get(pid);
            pending.delete(pid);
            if (head === undefined || !head.startsWith(`${resumed[1]}(`)) { unresolved.push(`orphan resume in ${pid}`); continue; }
            calls.push({ pid, text: head + resumed[2] });
        } else calls.push({ pid, text: rest });
    }
    // A process that exited inside a call still asked for the path: keep the request, result unknown.
    for (const [pid, head] of pending) calls.push({ pid, text: `${head}) = ?` });

    // The cwd of each (process, chdir epoch), from its AT_FDCWD decorations; decorations that disagree fail closed.
    const parsed = [], epoch = new Map(), cwd = new Map(), conflicted = new Set();
    for (const { pid, text } of calls) {
        const call = splitCall(text);
        if (!call) { unresolved.push(`unparsed call: ${text.slice(0, 120)}`); continue; }
        const key = `${pid}:${epoch.get(pid) ?? 0}`;
        for (const arg of call.args) {
            if (!arg.startsWith('AT_FDCWD')) continue;
            const dir = fdPath(arg);
            if (dir === null) continue; // an undecorated AT_FDCWD leaves this epoch's cwd unknown unless another call names it
            if (cwd.has(key) && cwd.get(key) !== dir) conflicted.add(key);
            cwd.set(key, dir);
        }
        parsed.push({ pid, key, call });
        if ((call.name === 'chdir' || call.name === 'fchdir') && !/^= -1\b/.test(call.result)) epoch.set(pid, (epoch.get(pid) ?? 0) + 1);
    }

    for (const { pid, key, call } of parsed) {
        const { name, args, result } = call;
        const failed = /^= (?:-1\b|\?)/.test(result);
        if (name === 'connect') {
            const kind = connectionKind(args[1] ?? '');
            if (kind) connections.add(kind);
            continue;
        }
        if (name === 'fchdir') continue; // only moves the cwd, which the next epoch's decorations show
        if (name === 'getdents64') {
            const dir = fdPath(args[0]);
            if (dir === null) { unresolved.push(`getdents64 on an undecorated fd in ${pid}: ${args[0]}`); continue; }
            if (dir === root) lists.add('.');
            else if (inRepo(local(dir))) lists.add(local(dir));
            continue;
        }
        const spec = PATH_CALLS[name];
        if (!spec) { unresolved.push(`untraced call ${name} in ${pid}`); continue; }
        const [dirIndex, pathIndex] = spec;
        const text = decodeString(args[pathIndex] ?? '');
        let path;
        if (text === null) { unresolved.push(`unreadable path in ${name} in ${pid}: ${(args[pathIndex] ?? '').slice(0, 80)}`); continue; }
        if (text === '' && dirIndex !== null && /AT_EMPTY_PATH/.test(args.join(','))) path = fdPath(args[dirIndex]);
        else if (text.startsWith('/')) path = text;
        else {
            const base = dirIndex === null || args[dirIndex].startsWith('AT_FDCWD')
                ? (conflicted.has(key) ? null : cwd.get(key) ?? null)
                : fdPath(args[dirIndex]);
            path = base === null ? null : posix.join(base, text);
            // `B/../A` names A only while B is a real directory (a link would lead elsewhere), so each directory a
            // `..` steps back out of was looked up too: record it, as the build tracer does.
            if (path !== null && text.split('/').includes('..')) {
                const parts = `${base}/${text}`.split('/');
                parts.forEach((part, index) => {
                    if (part !== '..' || index === 0) return;
                    const stepped = local(parts.slice(0, index).join('/') || '/');
                    if (inRepo(stepped)) probes.add(stepped);
                });
            }
        }
        if (path === null) { unresolved.push(`${name} relative to an fd or cwd that cannot be placed in ${pid}: ${args.slice(0, 2).join(', ').slice(0, 120)}`); continue; }
        const repoPath = local(path);
        if (repoPath === '.git/index' && name === 'openat') index = true;
        if (!inRepo(repoPath)) continue;
        if (name === 'openat') ((args[2] ?? '').includes('O_DIRECTORY') ? lists : failed ? probes : reads).add(repoPath);
        else if (name === 'execve') execs.add(repoPath);
        else probes.add(repoPath);
    }
    for (const path of reads) probes.delete(path);
    return { test, parser: TRACE_PARSER, reads: [...reads].sort(), probes: [...probes].sort(), lists: [...lists].sort(), execs: [...execs].sort(), index, connections: [...connections].sort(), unresolved };
}

/**
 * Identity of the sources one proof trace observed, so a saved trace is reused only while they are unchanged.
 * Read and executed files count by content (the test file always does), probed paths by being absent, a file or
 * a directory (a probe that starts to find its path, or finds a directory where a file was, can add a read), and listed
 * directories by their entry names (a new file can join a glob). `io.readBytes(path)` returns a Buffer or null;
 * `io.kindOf(path)` returns 'file', 'directory', 'other' or null; `io.listDir(dir)` returns entry names or null.
 */
export function traceFingerprint(summary, io) {
    const hash = createHash('sha256');
    const add = (tag, path, value) => hash.update(`${tag}\0${path}\0`).update(value ?? '\u0000missing').update('\0');
    for (const path of [...new Set([summary.test, ...(summary.reads || []), ...(summary.execs || [])])].sort()) add('content', path, io.readBytes(path));
    for (const path of [...(summary.probes || [])].sort()) add('kind', path, io.kindOf(path));
    for (const dir of [...(summary.lists || [])].sort()) add('entries', dir, JSON.stringify(io.listDir(dir)));
    if (summary.index) add('entries', '.git/index', JSON.stringify(io.tracked?.() ?? null));
    return hash.digest('hex');
}

/**
 * Tests whose saved trace cannot be reused: the traced run did not pass (exit code 0), the trace came from another
 * parser, it has a path it could not place (summariseTrace's `unresolved`), it has no fingerprint, or it no longer
 * matches the files it observed.
 */
export function staleTraces(traces, io) {
    const trusted = (trace) => trace.exitCode === 0 && trace.parser === TRACE_PARSER && Array.isArray(trace.unresolved) && trace.unresolved.length === 0;
    return traces.filter((trace) => !trusted(trace) || trace.fingerprint !== traceFingerprint(trace, io)).map((trace) => trace.test).sort();
}

/**
 * Everything Vitest resolved for a project (setup files, environment, pool, aliases, plugins), bar the config file's own
 * path, a random token and the reporters: those only print, and a traced run uses a silent one. Self-contained: the
 * traced runner gets this function as source text.
 */
export const setupOf = (project) => JSON.stringify([{ ...project.config, config: '', reporters: [], api: { ...project.config.api, token: '' } },
    project.vite.config.resolve.alias, project.vite.config.define, project.vite.config.plugins.map((plugin) => plugin.name)],
(_key, value) => (typeof value === 'function' || value instanceof RegExp ? String(value) : value));

/**
 * Draft-lane pilot (#8): tests whose earlier pass may stand in for a new run. Named by hand, because a trace cannot see
 * a test read the clock or draw a random number: each one only reads repository files and computes.
 */
export const REUSE_PILOT = Object.freeze([
    'tests/unit/ciSupersededRunConcurrency.test.js',
    'tests/unit/liveTypecheckGateContract.test.js',
    'tests/unit/retentionPolicyScan.test.js',
]);

/** What kind of trace line could not be used: a traced call's name or fixed words, never text from the line itself. */
function unresolvedClass(line) {
    const traced = new Set(PROOF_TRACE_FILTER.slice('trace='.length).split(','));
    for (const pattern of [/^([a-z][a-z0-9_]*) relative to an fd or cwd that cannot be placed in \d+\b/, /^unreadable path in ([a-z][a-z0-9_]*) in \d+\b/,
        /^(getdents64) on an undecorated fd in \d+\b/, /^unparsed call: ([a-z][a-z0-9_]*)\(/]) {
        const name = pattern.exec(line)?.[1];
        if (traced.has(name)) return name;
    }
    if (/^unparsed call: (?:<\.\.\. )?\?{4}/.test(line)) return 'unnamed call';
    return ['unparsed call', 'untraced call', 'unparsed line', 'nested unfinished call', 'orphan resume'].find((kind) => String(line).startsWith(kind)) ?? 'unclassified';
}

/** Why a trace with unusable lines is refused, as fixed kinds and counts. */
export function incompleteTrace({ unresolved }) {
    const counts = new Map();
    for (const line of unresolved) counts.set(unresolvedClass(line), (counts.get(unresolvedClass(line)) ?? 0) + 1);
    return `the trace is incomplete (${unresolved.length}: ${[...counts].map(([kind, count]) => `${kind} ${count}`).join(', ')})`;
}

/**
 * Why a saved receipt cannot stand in for running its test now, or null when it can. A receipt is a passing trace plus
 * the identity it ran under (repository, pull request, verifier version, runner image, Node, lockfile, resolved Vitest
 * setup, fixed environment) and its source. `producer` is the run whose artifact held it: a receipt counts only in the
 * run that made it, so a reused result is never passed on. Anything missing, different, unplaced or reached over a
 * connection means the test runs.
 */
export function receiptRefusal(receipt, { test, identity, names, io, producer }) {
    if (!receipt) return 'no receipt from an earlier run';
    if (receipt.test !== test) return 'the receipt is for another test';
    if (!/^\d+-\d+$/.test(receipt.source?.run ?? '') || !/^[0-9a-f]{40}$/.test(receipt.source?.head ?? '')) return 'the receipt names no source run';
    if (receipt.source.run !== producer) return 'the receipt was not made by the run that supplied it';
    for (const key of Object.keys(identity)) if (!identity[key] || receipt.identity?.[key] !== identity[key]) return `different ${key}`;
    if (!names?.length || JSON.stringify(receipt.names) !== JSON.stringify(names)) return 'different tests in the file';
    if (!Array.isArray(receipt.connections) || receipt.connections.length) return `the run used a connection (${receipt.connections?.join(', ') || 'not recorded'})`;
    if (Array.isArray(receipt.unresolved) && receipt.unresolved.length) return incompleteTrace(receipt);
    if (receipt.exitCode !== 0 || receipt.parser !== TRACE_PARSER || !Array.isArray(receipt.unresolved)) return 'not a passing trace in the current format';
    if (staleTraces([receipt], io).length) return 'an input changed';
    return null;
}

const parentOf = (path) => { const at = path.lastIndexOf('/'); return at < 0 ? '.' : path.slice(0, at); };

/**
 * Every change to one path that could alter a traced run, checked against the tests `select` picks for that path.
 *   - editing or deleting a tracked file: every test that read, ran or probed it; and, because a deletion also
 *     changes listings, every test that listed its directory (or, for the last file in a directory, probed or
 *     listed that directory or listed the one above it), or asked git for the tracked files;
 *   - adding a path some test probed and did not find, as a file and as a directory;
 *   - adding a file, or a directory with a file in it, to a directory some test listed, and anywhere for a test that
 *     asked git for the tracked files.
 * No path is excused for being common. `select(path)` returns the Set of tests picked, or a string saying why every
 * test runs (a whole-suite trigger, or a path that never reaches the draft lane). `ignored` holds paths git ignores,
 * which a pull request cannot add. Returns the misses, and how each path most tests share is covered.
 */
export function traceCoverage({ traces, tracked, ignored = new Set(), select }) {
    const known = new Set(tracked), filesUnder = new Map();
    for (const file of tracked) for (let dir = parentOf(file); ; dir = parentOf(dir)) { filesUnder.set(dir, (filesUnder.get(dir) || 0) + 1); if (dir === '.') break; }
    const users = new Map(), listers = new Map(), asksGit = new Set();
    const note = (map, path, test) => { if (!map.has(path)) map.set(path, new Set()); map.get(path).add(test); };
    for (const t of traces) {
        for (const path of [...t.reads, ...t.execs, ...t.probes]) note(users, path, t.test);
        for (const dir of t.lists) { note(listers, dir, t.test); note(users, dir, t.test); }
        if (t.index) asksGit.add(t.test);
    }
    const changes = new Map(); // changed path -> { kind, needs }
    const need = (path, kind, ...groups) => {
        if (!changes.has(path)) changes.set(path, { kind, needs: new Set() });
        for (const group of groups) for (const test of group || []) changes.get(path).needs.add(test);
    };
    for (const file of tracked) {
        need(file, 'edit or delete', users.get(file), asksGit);
        let dir = parentOf(file);
        need(file, 'edit or delete', listers.get(dir));
        while (dir !== '.' && filesUnder.get(dir) === 1) { need(file, 'edit or delete', users.get(dir), listers.get(parentOf(dir))); dir = parentOf(dir); }
    }
    const usable = (path) => !ignored.has(path);
    for (const [path, tests] of users) {
        if (known.has(path) || filesUnder.has(path) || !usable(path)) continue;
        need(path, 'add', tests, asksGit);
        need(`${path}/zz-new-entry.txt`, 'add', tests, asksGit);
    }
    for (const [dir, tests] of listers) {
        if (!usable(dir)) continue;
        const base = dir === '.' ? '' : `${dir}/`;
        need(`${base}zz-new-entry.txt`, 'add', tests, asksGit);
        need(`${base}zz-new-dir/zz-new-entry.txt`, 'add', tests, asksGit);
    }
    const misses = [], wholeSuite = new Map(), shared = { byWholeSuite: 0, bySelection: 0, missed: 0 };
    for (const [path, { kind, needs }] of changes) {
        const picked = select(path);
        const whole = typeof picked === 'string';
        if (whole) wholeSuite.set(picked, (wholeSuite.get(picked) || 0) + 1);
        const missed = whole ? [] : [...needs].filter((test) => !picked.has(test)).sort();
        if (missed.length) misses.push({ path, kind, missed });
        if (traces.length && needs.size >= 0.9 * traces.length) shared[whole ? 'byWholeSuite' : missed.length ? 'missed' : 'bySelection']++;
    }
    const count = (kind) => [...changes.values()].filter((c) => c.kind === kind).length;
    return { misses, edited: count('edit or delete'), added: count('add'), listed: listers.size, asksGit: asksGit.size, wholeSuite, shared };
}
