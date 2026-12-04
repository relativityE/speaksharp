"use strict";
// Live executor for the J1–J9 nightly regression (regression-run.cjs runSequence). One dispatch at a time:
//   preflight  read production's served `window.__APP_RELEASE__` and main's head; the sequence stops on any drift.
//   run        dispatch rc-gates.yml ONCE, bind to the exact workflow_run_id that dispatch returned (never "the latest
//              run"), check that run's workflow, event, branch, head SHA and attempt, wait for it to complete, download
//              its own `rwt-receipts-attempt-1` artifact into a fresh directory, run the existing bound finalizer
//              (`pnpm rwt:finalize`) on every receipt that has a worksheet, and hand the files to the scorer.
//
// Fail-closed rules (Sam, 12-04):
// - A dispatch is never repeated. If the dispatch does not return exactly one run link, or the run cannot be bound,
//   the executor throws; runSequence records a STOP and every later leg is NOT RUN. Nothing is retried or cancelled.
// - A rerun attempt (run_attempt > 1) is not this run's evidence: STOP.
// - A missing or failed download leaves no receipt, which the scorer turns into a STOP ("cleanup cannot be proven").
// - The run's conclusion is never read as a verdict: a diagnostic run always ends red. Only receipts count.
//
// Everything that touches GitHub, production or the shell is injected, so offline tests drive it with fakes.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { readArtifactDir } = require('./regression-run.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW_PATH = '.github/workflows/rc-gates.yml';
const ARTIFACT = 'rwt-receipts-attempt-1';
const SHA = /^[0-9a-f]{40}$/;
const RUN_LINK = /https:\/\/github\.com\/relativityE\/speaksharp\/actions\/runs\/(\d+)\b/g;
const short = (t, n = 200) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };

class ExecutorStop extends Error {}

/** Default `gh` runner: argv only (no shell), bounded output; resolves { code, stdout, stderr } and never rejects. */
function defaultGh(args, { timeoutMs = 120_000 } = {}) {
    return new Promise((resolve) => {
        execFile('gh', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: timeoutMs }, (err, stdout, stderr) => {
            resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' });
        });
    });
}

/** Default served-release reader: the reviewed production-release policy reader (exactly one marker, full SHA). */
async function defaultReadServed(expectedSha) {
    const { verifyServedRelease } = await import(path.join(__dirname, '../../../scripts/production-release-policy.mjs'));
    const v = await verifyServedRelease(expectedSha);
    if (v.allowed) return expectedSha;
    return v.reason === 'served-mismatch' ? v.observedSha : null;
}

/** Default finalizer: `pnpm -s rwt:finalize`. Exit 0/1/2 (PASS/FAIL/INCOMPLETE) all wrote final.json; anything else did not. */
function defaultFinalize({ receipt, worksheet, readback, repoRoot }) {
    const args = ['-s', 'rwt:finalize', '--', '--receipt', receipt, '--worksheet', worksheet, ...(readback ? ['--readback', readback] : [])];
    return new Promise((resolve) => {
        execFile('pnpm', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 120_000 }, (err) => {
            resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0 });
        });
    });
}

function createLiveExecutor({
    expectedSha,
    workDir,
    gh = defaultGh,
    readServed = defaultReadServed,
    finalize = defaultFinalize,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
    pollMs = 30_000,
    deadlineMs = 120 * 60_000,
    repoRoot = path.resolve(__dirname, '../../..'),
    log = () => {},
}) {
    if (!SHA.test(expectedSha ?? '')) throw new Error('the live executor needs the exact 40-hex release SHA');
    if (!workDir || !path.isAbsolute(workDir)) throw new Error('the live executor needs an absolute work directory');
    const dispatched = new Set();

    async function ghJson(args, what) {
        const r = await gh(args);
        if (r.code !== 0) throw new ExecutorStop(`${what}: gh exited ${r.code}: ${short(r.stderr)}`);
        try { return JSON.parse(r.stdout); } catch { throw new ExecutorStop(`${what}: gh returned unreadable JSON`); }
    }

    async function readMain() {
        const r = await gh(['api', `repos/${REPO}/git/ref/heads/main`, '--jq', '.object.sha']);
        const sha = r.stdout.trim();
        return r.code === 0 && SHA.test(sha) ? sha : null;
    }

    async function preflight() {
        const [served, main] = await Promise.all([readServed(expectedSha), readMain()]);
        return { served, main };
    }

    function checkRun(run, runId, when) {
        const bad = [];
        if (String(run.id) !== runId) bad.push(`id ${run.id}`);
        if (run.path !== WORKFLOW_PATH) bad.push(`workflow ${run.path}`);
        if (run.event !== 'workflow_dispatch') bad.push(`event ${run.event}`);
        if (run.head_branch !== 'main') bad.push(`branch ${run.head_branch}`);
        if (run.head_sha !== expectedSha) bad.push(`head ${String(run.head_sha).slice(0, 12)}`);
        if (run.run_attempt !== 1) bad.push(`attempt ${run.run_attempt}`);
        if (bad.length) throw new ExecutorStop(`run ${runId} ${when} is not this dispatch's evidence (${bad.join(', ')})`);
    }

    async function run(d, argv) {
        if (dispatched.has(d.id)) throw new ExecutorStop(`${d.id} was already dispatched in this sequence; a dispatch is never repeated`);
        if (argv[0] !== 'workflow' || argv[1] !== 'run' || argv[2] !== 'rc-gates.yml' || argv[3] !== '--ref' || argv[4] !== 'main')
            throw new ExecutorStop(`${d.id}: refusing an argv that is not "gh workflow run rc-gates.yml --ref main ..."`);
        dispatched.add(d.id);
        log(`dispatch ${d.id}`);
        const res = await gh([...argv, '-R', REPO], { timeoutMs: 60_000 });
        const ids = [...new Set([...`${res.stdout}\n${res.stderr}`.matchAll(RUN_LINK)].map((m) => m[1]))];
        if (res.code !== 0 || ids.length !== 1) {
            throw new ExecutorStop(`${d.id}: the dispatch did not return exactly one run link (gh exit ${res.code}, ${ids.length} link(s)); `
                + 'not re-dispatched: reconcile it by hand before any other run');
        }
        const runId = ids[0];
        const runUrl = `https://github.com/${REPO}/actions/runs/${runId}`;
        const api = ['api', `repos/${REPO}/actions/runs/${runId}`];
        checkRun(await ghJson(api, `${d.id} run ${runId}`), runId, 'at dispatch');
        log(`${d.id} bound to ${runUrl}`);

        const deadline = now() + deadlineMs;
        let latest;
        for (;;) {
            latest = await ghJson(api, `${d.id} run ${runId}`);
            if (latest.status === 'completed') break;
            if (now() >= deadline) {
                throw new ExecutorStop(`${d.id}: run ${runId} did not complete within ${Math.round(deadlineMs / 60_000)} min `
                    + `(status ${latest.status}); not cancelled and not re-dispatched`);
            }
            await sleep(pollMs);
        }
        checkRun(latest, runId, 'at completion');

        const dir = path.join(workDir, `${d.id}-${runId}`);
        if (fs.existsSync(dir)) throw new ExecutorStop(`${d.id}: ${dir} already exists; evidence is never mixed across runs`);
        fs.mkdirSync(dir, { recursive: true });
        const dl = await gh(['run', 'download', runId, '-R', REPO, '-n', ARTIFACT, '-D', dir], { timeoutMs: 300_000 });
        const notes = [];
        if (dl.code !== 0) notes.push(`artifact ${ARTIFACT} not downloaded (gh exit ${dl.code}); no receipt is evidence of nothing`);

        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.receipt.json'))) {
            const suite = f.slice(0, -'.receipt.json'.length);
            const worksheet = path.join(dir, `${suite}.human-worksheet.md`);
            if (!fs.existsSync(worksheet)) { notes.push(`${suite}: no worksheet, not finalized`); continue; }
            const readbackPath = path.join(dir, `${suite}.readback-verdicts.json`);
            const fin = await finalize({ receipt: path.join(dir, f), worksheet, readback: fs.existsSync(readbackPath) ? readbackPath : null, repoRoot });
            if (![0, 1, 2].includes(fin.code)) notes.push(`${suite}: rwt:finalize exited ${fin.code}; the raw receipt is scored`);
        }
        return { runUrl, artifact: ARTIFACT, conclusion: latest.conclusion ?? null, notes, files: readArtifactDir(dir) };
    }

    return { preflight, run };
}

module.exports = { ARTIFACT, ExecutorStop, REPO, WORKFLOW_PATH, createLiveExecutor };
