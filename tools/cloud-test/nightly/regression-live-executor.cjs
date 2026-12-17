"use strict";
// Live executor for the J1–J9 nightly regression (regression-run.cjs runSequence). One dispatch at a time:
//   preflight  read production's served `window.__APP_RELEASE__` and main's head; the sequence stops on any drift.
//   run        dispatch rc-gates.yml ONCE, bind to the exact workflow_run_id that dispatch returned (never "the latest
//              run"), check that run's workflow, event, branch, head SHA and attempt, wait for it to complete, download
//              its own artifact into a fresh directory (`rwt-receipts-attempt-1`; J8: its own job's `rwt-j8-runner-attempt-1`),
//              run the existing bound finalizer (`pnpm rwt:finalize`) on every receipt that has a worksheet, settle each
//              receipt's automated rows with its readback (automatedEvaluation, so an observed telemetry FAIL is not held
//              behind the blank human worksheet), and hand the files to the scorer. J8's runner already finalized its own
//              evidence; its artifact is scored from the runner's summary.
//
// Fail-closed rules (Sam, 12-04):
// - A dispatch is never repeated. If the dispatch does not return exactly one run link, or the run cannot be bound,
//   the executor throws; runSequence records a STOP and every later leg is NOT RUN. Nothing is retried or cancelled.
// - A rerun attempt (run_attempt > 1) is not this run's evidence: STOP.
// - A read of the exact run id the dispatch returned that answers HTTP 404 is read again, at most NOT_FOUND_READS times in all,
//   NOT_FOUND_WAIT_MS apart (12-07: J8 run 47742984197 answered 404 right after its dispatch, then completed). A persistent 404,
//   any other read error and any identity mismatch still STOP; the dispatch itself is never repeated.
// - A missing or failed download leaves no receipt, which the scorer turns into a STOP ("cleanup cannot be proven").
// - The run's conclusion is never read as a verdict: a diagnostic run always ends red. Only receipts count.
//
// Everything that touches GitHub, production or the shell is injected, so offline tests drive it with fakes.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
// Not from regression-run.cjs: that module requires this one before its exports exist when it is the CLI (Codex P1 on c85ff7fe).
const { NIGHTLY, STRICT } = require('./release-binding-policy.cjs');
const { UNFINALIZED_NOTE, UNFINALIZED_SUITES, readArtifactDir } = require('./artifact-files.cjs');

const REPO = 'relativityE/speaksharp';
const WORKFLOW_PATH = '.github/workflows/rc-gates.yml';
const ARTIFACT = 'rwt-receipts-attempt-1';
/** rc-gates' j8-runner job uploads `rwt-j8-runner-attempt-${run_attempt}`; only attempt 1 is this run's evidence. */
const J8_ARTIFACT = 'rwt-j8-runner-attempt-1';
const SHA = /^[0-9a-f]{40}$/;
const RUN_LINK = /https:\/\/github\.com\/relativityE\/speaksharp\/actions\/runs\/(\d+)\b/g;
/** Bounded recovery of a GitHub read miss on the bound run id: total reads and the wait between them. */
const NOT_FOUND_READS = 4;
const NOT_FOUND_WAIT_MS = 5_000;
const NOT_FOUND = /\bHTTP 404\b/;
/** A status read's subprocess bound (the default `gh` bound), never more than the run's remaining time. */
const READ_TIMEOUT_MS = 120_000;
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
async function defaultDiscoverTrustedServed() {
    const { discoverServedRelease } = await import(path.join(__dirname, '../../../scripts/production-release-policy.mjs'));
    return discoverServedRelease();
}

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

/**
 * Default settlement: the reviewed finalizer's automated half (scripts/rwt-automated-evaluation.mts, the same CLI J8's runner
 * uses) over the receipt and its readback, with an explicit PATH-only env (it reads only its two files). Its one JSON line is
 * written to `out`, bound to the exact receipt and readback bytes. Exit 0 = written; anything else wrote nothing.
 */
function defaultSettle({ receipt, readback, out, repoRoot }) {
    const tsx = path.join(repoRoot, 'node_modules', '.bin', 'tsx');
    const args = [path.join(repoRoot, 'scripts', 'rwt-automated-evaluation.mts'), receipt, ...(readback ? [readback] : [])];
    return new Promise((resolve) => {
        execFile(tsx, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 120_000, env: { PATH: process.env.PATH ?? '' } }, (err, stdout) => {
            if (err) { resolve({ code: typeof err.code === 'number' ? err.code : 1 }); return; }
            let ev;
            try { ev = JSON.parse(String(stdout).trim().split('\n').pop()); } catch { resolve({ code: 65 }); return; }
            const digest = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
            fs.writeFileSync(out, `${JSON.stringify({ suite: ev?.suite ?? null, release: ev?.release ?? null, receiptSha256: digest(receipt),
                readbackSha256: readback ? digest(readback) : null, errors: Array.isArray(ev?.errors) ? ev.errors : ['no errors list'],
                rows: Array.isArray(ev?.rows) ? ev.rows.map((r) => ({ step: r.step, verdict: r.verdict, detail: r.detail })) : [] }, null, 2)}\n`);
            resolve({ code: 0 });
        });
    });
}

function createLiveExecutor({
    expectedSha,
    orchestrationSha = expectedSha,
    releasePolicy = STRICT,
    discoverTrustedServed = defaultDiscoverTrustedServed,
    workDir,
    gh = defaultGh,
    readServed = defaultReadServed,
    finalize = defaultFinalize,
    settle = defaultSettle,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
    pollMs = 30_000,
    deadlineMs = 120 * 60_000,
    repoRoot = path.resolve(__dirname, '../../..'),
    log = () => {},
}) {
    if (!SHA.test(expectedSha ?? '')) throw new Error('the live executor needs the exact 40-hex release SHA');
    if (![STRICT, NIGHTLY].includes(releasePolicy) || !SHA.test(orchestrationSha ?? '') ||
        (releasePolicy === STRICT && orchestrationSha !== expectedSha)) throw new Error('unverified orchestration source policy');
    if (!workDir || !path.isAbsolute(workDir)) throw new Error('the live executor needs an absolute work directory');
    const dispatched = new Set();

    /**
     * One status read of the bound run, inside the run's deadline (Sam 12-07 on 8629c389): the remaining time is checked
     * immediately before every read (including after a 404 backoff), the read's subprocess is capped to it, and an answer that
     * returns at or after the cutoff is not used. A 404 is read again (bounded); any other failure or unreadable JSON STOPs.
     */
    async function readRun(api, what, deadline) {
        const late = (how) => new ExecutorStop(`${what}: did not complete within ${Math.round(deadlineMs / 60_000)} min (${how}); `
            + 'not cancelled and not re-dispatched');
        for (let read = 1; ; read += 1) {
            const remaining = deadline - now();
            if (remaining <= 0) throw late('the deadline passed before the read');
            const r = await gh(api, { timeoutMs: Math.min(READ_TIMEOUT_MS, remaining) });
            if (now() >= deadline) throw late(`the read returned at or after the deadline (gh exit ${r.code}); its answer is not used`);
            if (r.code === 0 || !NOT_FOUND.test(r.stderr ?? '')) {
                if (r.code !== 0) throw new ExecutorStop(`${what}: gh exited ${r.code}: ${short(r.stderr)}`);
                try { return JSON.parse(r.stdout); } catch { throw new ExecutorStop(`${what}: gh returned unreadable JSON`); }
            }
            if (read >= NOT_FOUND_READS) {
                throw new ExecutorStop(`${what}: gh exited ${r.code}: ${short(r.stderr)} (still not found after ${read} reads `
                    + `${NOT_FOUND_WAIT_MS / 1000} s apart; not re-dispatched)`);
            }
            if (now() + NOT_FOUND_WAIT_MS >= deadline) {
                throw new ExecutorStop(`${what}: gh exited ${r.code}: ${short(r.stderr)} (another read would pass the run's `
                    + `${deadlineMs / 1000} s deadline; not re-dispatched)`);
            }
            log(`${what}: HTTP 404, reading the same run again in ${NOT_FOUND_WAIT_MS / 1000} s (${read}/${NOT_FOUND_READS})`);
            await sleep(NOT_FOUND_WAIT_MS);
        }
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
        if (run.head_sha !== orchestrationSha) bad.push(`head ${String(run.head_sha).slice(0, 12)}`);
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
        // One deadline from dispatch: the identity read and its bounded 404 recovery count against it (Sam 12-07).
        const deadline = now() + deadlineMs;
        checkRun(await readRun(api, `${d.id} run ${runId}`, deadline), runId, 'at dispatch');
        log(`${d.id} bound to ${runUrl}`);

        let latest;
        for (;;) {
            latest = await readRun(api, `${d.id} run ${runId}`, deadline);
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
        const artifact = d.parentRunner ? J8_ARTIFACT : ARTIFACT;
        const dl = await gh(['run', 'download', runId, '-R', REPO, '-n', artifact, '-D', dir], { timeoutMs: 300_000 });
        // Sam on 192afe5e: a failed download can leave a partial, convincing receipt or runner log behind. Nothing from it is
        // settled, finalized or scored: the dispatch STOPs here (it is never repeated).
        if (dl.code !== 0) throw new ExecutorStop(`${d.id}: artifact ${artifact} download from run ${runId} failed (gh exit ${dl.code}); nothing it wrote is scored`);
        const notes = [];
        // J8's parent runner already settled its own readback and evaluation; its summary is scored as written.
        if (d.parentRunner) return { runUrl, artifact, orchestrationSha, conclusion: latest.conclusion ?? null, notes, files: readArtifactDir(dir) };

        const unfinalized = (f) => UNFINALIZED_SUITES.includes(f.slice(0, -'.receipt.json'.length));
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.receipt.json') && unfinalized(x))) notes.push(`${f.slice(0, -'.receipt.json'.length)}: ${UNFINALIZED_NOTE}`);
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.receipt.json') && !unfinalized(x))) {
            const suite = f.slice(0, -'.receipt.json'.length);
            const readbackPath = path.join(dir, `${suite}.readback-verdicts.json`);
            const out = path.join(dir, `${suite}.automated.json`);
            const st = await settle({ receipt: path.join(dir, f), readback: fs.existsSync(readbackPath) ? readbackPath : null, out, repoRoot });
            if (st.code !== 0) {
                fs.rmSync(out, { force: true });
                notes.push(`${suite}: automated readback settlement exited ${st.code}; the raw receipt is scored`);
            }
        }
        for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.receipt.json') && !unfinalized(x))) {
            const suite = f.slice(0, -'.receipt.json'.length);
            const worksheet = path.join(dir, `${suite}.human-worksheet.md`);
            if (!fs.existsSync(worksheet)) { notes.push(`${suite}: no worksheet, not finalized`); continue; }
            const readbackPath = path.join(dir, `${suite}.readback-verdicts.json`);
            const fin = await finalize({ receipt: path.join(dir, f), worksheet, readback: fs.existsSync(readbackPath) ? readbackPath : null, repoRoot });
            if (![0, 1, 2].includes(fin.code)) notes.push(`${suite}: rwt:finalize exited ${fin.code}; the raw receipt is scored`);
        }
        return { runUrl, artifact, orchestrationSha, conclusion: latest.conclusion ?? null, notes, files: readArtifactDir(dir) };
    }

    return { preflight, run, orchestrationSha, discoverTrustedServed };
}

module.exports = { ARTIFACT, ExecutorStop, J8_ARTIFACT, NOT_FOUND_READS, NOT_FOUND_WAIT_MS, REPO, WORKFLOW_PATH, createLiveExecutor };
