"use strict";
// The live CLI's REAL entry point (`node regression-run.cjs live ...`), offline. Every external call goes through the preloaded
// fake transport (installFakeTransport below): nothing real is dispatched, read or finalized. Codex P1 on c85ff7fe:
// started as the main module, the runner required the executor before its own exports existed, so the executor captured
// `readArtifactDir` as undefined and the first completed dispatch threw before any receipt was scored.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describe, it } = require('node:test');
const { expect } = require('./expect-lite.cjs');
const seq = require('../regression-sequence.cjs');

const SHA = 'd4e50f40bae176fa3083d9068cd8e362625a060f';
const NIGHTLY = path.resolve(__dirname, '..');
const GRANT = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b'; // a v4 UUID, the live grant contract

/**
 * The fake transport, preloaded into the CLI child with `node --require`: every external call is faked, so nothing real is
 * dispatched or read. It lives in this test (written to the test's own scratch directory as the preload) rather than as a
 * separate fixture file, so the code that fakes the transport is part of the executed test itself.
 *   - child_process.execFile: `gh`, `pnpm` and the repo's settlement tsx are answered; any other program is refused and logged.
 *   - globalThis.fetch: only the production page is answered (serving FAKE_SHA); any other URL is refused and logged.
 * Every call is appended to FAKE_TRANSPORT_LOG as one JSON line, so the test can prove what the CLI tried to do.
 */
function installFakeTransport() {
    const fs = require('node:fs');
    const path = require('node:path');
    const childProcess = require('node:child_process');

    const SHA = process.env.FAKE_SHA;
    const LOG = process.env.FAKE_TRANSPORT_LOG;
    const REPO = 'relativityE/speaksharp';
    const log = (entry) => fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
    const seq = require(path.join(process.env.FAKE_NIGHTLY_DIR, 'regression-sequence.cjs'));

    /** run id → dispatch, bound from the dispatch's own spec and grep inputs. */
    const runs = new Map();
    let nextRun = 9000;
    const input = (args, name) => {
        const i = args.findIndex((a, k) => args[k - 1] === '-f' && a.startsWith(`${name}=`));
        return i < 0 ? null : args[i].slice(name.length + 1);
    };

    function receipt(suite) {
        const rows = [{ step: 'product step', verdict: 'PASS', detail: 'ok' }];
        if (suite !== 'returning-signout-j1d') rows.push({ step: 'run-owned cleanup', verdict: 'PASS', detail: 'deleted, zero residue' });
        return { suite, release: SHA, meta: {}, rows, nonGating: [], readback: { journeys: [], missingBindings: [] }, testStatus: 'passed' };
    }

    function gh(args) {
        if (args[0] === 'workflow' && args[1] === 'run') {
            const spec = input(args, 'diagnostic_dast_spec');
            const grep = input(args, 'diagnostic_dast_grep');
            const d = seq.DISPATCHES.find((x) => x.spec === spec && seq.dispatchArgv(x, { expectedSha: SHA, claudeGrant: input(args, 'rwt_claude_grant') ?? '' })
                .includes(`diagnostic_dast_grep=${grep}`));
            if (!d) return { code: 1, stdout: '', stderr: 'fake: no planned dispatch matches' };
            nextRun += 1;
            runs.set(String(nextRun), d);
            return { code: 0, stdout: `https://github.com/${REPO}/actions/runs/${nextRun}\n`, stderr: '' };
        }
        if (args[0] === 'api' && args[1] === `repos/${REPO}/git/ref/heads/main`) return { code: 0, stdout: `${SHA}\n`, stderr: '' };
        const m = /^repos\/relativityE\/speaksharp\/actions\/runs\/(\d+)$/.exec(args[1] ?? '');
        if (args[0] === 'api' && m && runs.has(m[1])) {
            return { code: 0, stdout: JSON.stringify({ id: Number(m[1]), path: '.github/workflows/rc-gates.yml', event: 'workflow_dispatch',
                head_branch: 'main', head_sha: SHA, run_attempt: 1, status: 'completed', conclusion: 'failure' }), stderr: '' };
        }
        if (args[0] === 'run' && args[1] === 'download' && runs.has(args[2])) {
            const dir = args[args.indexOf('-D') + 1];
            for (const suite of Object.keys(runs.get(args[2]).suites)) fs.writeFileSync(path.join(dir, `${suite}.receipt.json`), JSON.stringify(receipt(suite)));
            return { code: 0, stdout: '', stderr: '' };
        }
        return { code: 1, stdout: '', stderr: 'fake: unknown gh call' };
    }

    childProcess.execFile = function fakeExecFile(file, args, options, callback) {
        const cb = typeof options === 'function' ? options : callback;
        // The executor's two local evaluation programs are answered without running: the finalizer (`pnpm rwt:finalize`) reports
        // INCOMPLETE and the automated settlement (the repo's own tsx) exits 2, so the raw receipts are scored.
        const tsx = typeof file === 'string' && file.endsWith(`${path.sep}node_modules${path.sep}.bin${path.sep}tsx`)
            && args[0]?.endsWith(`${path.sep}scripts${path.sep}rwt-automated-evaluation.mts`);
        const kind = file === 'gh' || file === 'pnpm' ? file : tsx ? 'tsx' : 'UNEXPECTED';
        let r;
        if (kind === 'gh') r = gh(args);
        else if (kind === 'pnpm' || kind === 'tsx') r = { code: 2, stdout: '', stderr: '' };
        else r = { code: 127, stdout: '', stderr: 'fake: refused' };
        log({ kind, file, args });
        const err = r.code === 0 ? null : Object.assign(new Error(r.stderr || `exit ${r.code}`), { code: r.code });
        process.nextTick(() => cb(err, r.stdout, r.stderr));
        return { pid: 0, kill() {} };
    };

    globalThis.fetch = async (url) => {
        const u = String(url);
        if (u === 'https://speaksharp-public.vercel.app/') {
            log({ kind: 'fetch', url: u });
            const html = `<!doctype html><script>window.__APP_RELEASE__="${SHA}";</script>`;
            return new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
        }
        log({ kind: 'UNEXPECTED', url: u });
        throw new Error('fake: refused');
    };
}

function runCli() {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-cli-'));
    const workDir = path.join(scratch, 'run');
    const logFile = path.join(scratch, 'transport.jsonl');
    fs.writeFileSync(logFile, '');
    const PRELOAD = path.join(scratch, 'fake-live-transport.cjs');
    fs.writeFileSync(PRELOAD, `"use strict";\n(${installFakeTransport.toString()})();\n`);
    const r = spawnSync(process.execPath, ['--require', PRELOAD, path.join(NIGHTLY, 'regression-run.cjs'), 'live', '--sha', SHA,
        '--work-dir', workDir, '--ack', 'NIGHTLY-J1-J9-LIVE', '--claude-grant', GRANT],
    { cwd: NIGHTLY, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, FAKE_SHA: SHA, FAKE_TRANSPORT_LOG: logFile, FAKE_NIGHTLY_DIR: NIGHTLY } });
    const calls = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const verdicts = fs.existsSync(path.join(workDir, 'verdicts.json')) ? JSON.parse(fs.readFileSync(path.join(workDir, 'verdicts.json'), 'utf8')) : null;
    return { r, calls, verdicts, workDir };
}

describe('live CLI entry point (fake transport)', () => {
    it('runs every planned dispatch in order and scores each one\'s receipts, with nothing real dispatched', () => {
        const { r, calls, verdicts, workDir } = runCli();
        expect(calls.filter((c) => c.kind === 'UNEXPECTED')).toEqual([]);
        expect(r.stderr).not.toContain('is not a function');
        expect(r.status).toBe(0);
        const planned = seq.buildPlan({ mode: 'rehearsal', claudeGrant: GRANT }).steps.filter((s) => s.kind === 'dispatch').map((s) => s.id);
        expect(verdicts.order).toEqual(planned);
        expect(verdicts.stopped).toBe(null);
        // Reached scoring: a dispatched leg's verdict came from its receipt, not from a stop.
        // The fake settlement never answers, so the required rows were never checked: a clean raw receipt holds, never passes.
        for (const leg of ['J4.a', 'J1.a', 'J5.a']) {
            expect(verdicts.verdicts[leg].outcome).toBe('HOLD');
            expect(verdicts.verdicts[leg].reason).toContain('the required rows were not proven');
        }
        expect(fs.existsSync(path.join(workDir, 'report.md'))).toBe(true);
        // Exactly one dispatch per planned step, each through the fake `gh`; production was read only through the fake fetch.
        expect(calls.filter((c) => c.kind === 'gh' && c.args[0] === 'workflow')).toHaveLength(planned.length);
        expect(calls.some((c) => c.kind === 'fetch')).toBe(true);
        // Each receipt went through the automated readback settlement (faked here), and a failed settlement is only a note.
        expect(calls.filter((c) => c.kind === 'tsx').length).toBeGreaterThan(0);
    });
});
