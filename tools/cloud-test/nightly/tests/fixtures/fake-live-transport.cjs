"use strict";
// Preloaded with `node --require` by regression-live-cli.test.cjs ONLY: the live CLI's real entry point
// (`node regression-run.cjs live ...`) runs with every external call faked, so nothing real is dispatched or read.
//   - child_process.execFile: `gh` and `pnpm` are answered here; any other program is refused and logged as UNEXPECTED.
//   - globalThis.fetch: only the production page is answered (serving FAKE_SHA); any other URL is refused and logged.
// Every call is appended to FAKE_TRANSPORT_LOG as one JSON line, so the test can prove what the CLI tried to do.
const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

const SHA = process.env.FAKE_SHA;
const LOG = process.env.FAKE_TRANSPORT_LOG;
const REPO = 'relativityE/speaksharp';
const log = (entry) => fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
const seq = require(path.join(__dirname, '..', '..', 'regression-sequence.cjs'));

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
