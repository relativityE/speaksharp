#!/usr/bin/env node
/**
 * #8 real-trace proof for the per-test tracer (scripts/lib/affectedTestSelection.mjs summariseTrace). Linux + strace.
 *
 *   node scripts/ci-affected-tests-dirfd-proof.mjs
 *
 * Builds a tiny fixture in a fresh temporary root (root, A and B each hold their own fixture.json) and runs a reader
 * under the same strace as ci-affected-tests-proof.mjs, with its cwd in B. The reader opens a handle on ../A, lists A
 * through that handle, probes ../fixture.override.json through it (absent: the higher-priority input), and reads
 * fixture.json relative to it. The proof then requires:
 *   1. the reader ran successfully and the trace placed every path: the read is A/fixture.json (not B's, not the
 *      root's), A is listed and fixture.override.json is probed;
 *   2. changing A/fixture.json alone makes the saved trace stale;
 *   3. negative control: changing B/fixture.json and the root fixture.json leaves it current;
 *   4. a new entry in A, listed only through the handle, makes it stale;
 *   5. the absent higher-priority input becoming present makes it stale;
 *   6. the same trace with its fd decorations stripped cannot place the read and is refused;
 *   7. a run that did not exit 0 is refused even with a complete trace.
 * Exits 1 on any failure. It writes only inside its own temporary directory.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROOF_TRACE_FILTER, staleTraces, summariseTrace, traceFingerprint } from './lib/affectedTestSelection.mjs';

const fail = (message) => { console.error(`FAIL ${message}`); process.exit(1); };
const pass = (message) => console.log(`PASS ${message}`);
if (process.platform !== 'linux') fail('needs Linux (strace)');

const READER = `import os
import sys

# cwd is B. Every access below is relative to a handle on the sibling directory A.
handle = os.open("../A", os.O_RDONLY | os.O_DIRECTORY)
try:
    names = sorted(os.listdir(handle))
    try:
        os.close(os.open("../fixture.override.json", os.O_RDONLY, dir_fd=handle))
        source = "../fixture.override.json"
    except FileNotFoundError:
        source = "fixture.json"
    data = os.open(source, os.O_RDONLY, dir_fd=handle)
    try:
        sys.stdout.write(os.read(data, 4096).decode("utf-8").strip() + "\\n" + ",".join(names) + "\\n")
    finally:
        os.close(data)
finally:
    os.close(handle)
`;

const work = realpathSync(mkdtempSync(join(tmpdir(), 'trace-dirfd-')));
const root = join(work, 'repo');
const edit = (path, text) => writeFileSync(join(root, path), text);
mkdirSync(join(root, 'A'), { recursive: true });
mkdirSync(join(root, 'B'));
edit('fixture.json', '{"dir":"root"}\n');
edit('A/fixture.json', '{"dir":"A"}\n');
edit('B/fixture.json', '{"dir":"B"}\n');
edit('reader.py', READER);
const test = 'reader.py';
const raw = join(work, 'reader.strace');
const run = spawnSync('strace', ['-f', '-qq', '-y', '-s', '4096', '-e', PROOF_TRACE_FILTER, '-o', raw, 'python3', '-I', join(root, test)],
    { cwd: join(root, 'B'), encoding: 'utf8' });
if (run.error) fail(`strace did not start: ${run.error.message}`);
if (run.status !== 0) fail(`traced reader exited ${run.status}: ${run.stderr.trim().slice(0, 300)}`);
if (run.stdout !== '{"dir":"A"}\nfixture.json\n') fail(`reader printed ${JSON.stringify(run.stdout)}, expected A's fixture.json and A's listing`);
const traceText = readFileSync(raw, 'utf8');

const io = {
    readBytes: (path) => { try { return statSync(join(root, path)).isFile() ? readFileSync(join(root, path)) : Buffer.from('<directory>'); } catch { return null; } },
    kindOf: (path) => { try { const s = statSync(join(root, path)); return s.isFile() ? 'file' : s.isDirectory() ? 'directory' : 'other'; } catch { return null; } },
    listDir: (path) => { try { return readdirSync(join(root, path)).sort(); } catch { return null; } },
};
const traced = { ...summariseTrace(traceText, { root, test }), exitCode: run.status };
if (traced.unresolved.length) fail(`trace has unplaced paths: ${traced.unresolved.slice(0, 3).join(' | ')}`);
if (!traced.reads.includes('A/fixture.json')) fail(`A/fixture.json not recorded as read (reads: ${traced.reads.join(', ')})`);
for (const other of ['fixture.json', 'B/fixture.json']) if (traced.reads.includes(other)) fail(`${other} recorded as read`);
if (!traced.lists.includes('A')) fail(`A not recorded as listed (lists: ${traced.lists.join(', ')})`);
if (!traced.probes.includes('fixture.override.json')) fail(`fixture.override.json not recorded as probed (probes: ${traced.probes.join(', ')})`);
pass(`1 reader exited 0; every path placed: reads ${traced.reads.join(', ')}; lists ${traced.lists.join(', ')}; probes ${traced.probes.join(', ')}`);

const saved = { ...traced, fingerprint: traceFingerprint(traced, io) };
const current = () => staleTraces([saved], io).length === 0;
if (!current()) fail('fresh trace is not current');
const expectStale = (label, change, undo) => {
    change();
    if (current()) fail(`${label} did not make the trace stale`);
    undo();
    if (!current()) fail(`undoing "${label}" did not make the trace current again`);
};
expectStale('changing A/fixture.json', () => edit('A/fixture.json', '{"dir":"A","changed":true}\n'), () => edit('A/fixture.json', '{"dir":"A"}\n'));
pass('2 changing A/fixture.json alone makes the trace stale');

edit('B/fixture.json', '{"dir":"B","changed":true}\n');
edit('fixture.json', '{"dir":"root","changed":true}\n');
if (!current()) fail('changing B/fixture.json or the root fixture.json made the trace stale');
pass('3 negative control: changing B/fixture.json and the root fixture.json leaves it current');

expectStale('a new entry in A', () => edit('A/new.json', '{}\n'), () => rmSync(join(root, 'A/new.json')));
pass('4 a new entry in A, listed only through the handle, makes the trace stale');

expectStale('fixture.override.json appearing', () => edit('fixture.override.json', '{"dir":"override"}\n'), () => rmSync(join(root, 'fixture.override.json')));
pass('5 the absent higher-priority input becoming present makes the trace stale');

const stripped = traceText.replace(/(AT_FDCWD|\b\d+)<[^>\n]*>/g, '$1');
const blind = { ...summariseTrace(stripped, { root, test }), exitCode: 0 };
if (!blind.unresolved.length) fail('a trace without fd decorations still placed every path');
if (blind.reads.includes('fixture.json')) fail('a trace without fd decorations recorded the root fixture.json');
if (staleTraces([{ ...blind, fingerprint: traceFingerprint(blind, io) }], io).join() !== test) fail('an unplaced trace was not refused');
pass(`6 without fd decorations the read cannot be placed (${blind.unresolved.length} unplaced) and the trace is refused`);

if (staleTraces([{ ...saved, exitCode: 1 }], io).join() !== test) fail('a failed run was not refused');
pass('7 a run that did not exit 0 is refused even with a complete trace');
console.log('RESULT: PASS');
