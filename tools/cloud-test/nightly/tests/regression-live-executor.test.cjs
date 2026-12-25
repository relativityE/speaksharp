"use strict";
// The nightly's live executor, offline: a fake `gh`, a fake production reader and a fake finalizer. It must bind to the
// exact run its own dispatch returned, never dispatch twice, never accept a rerun attempt or another workflow's run,
// and turn every fault into a STOP rather than a verdict. No network, no dispatch.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { expect } = require('./expect-lite.cjs');
const seq = require('../regression-sequence.cjs');
const run = require('../regression-run.cjs');
const { ARTIFACT, ExecutorStop, J8_ARTIFACT, createLiveExecutor } = require('../regression-live-executor.cjs');
const { J8_SUITE } = require('../j8-receipt-mapping.cjs');
const { readArtifactDir } = require('../artifact-files.cjs');

const SHA = 'd4e50f40bae176fa3083d9068cd8e362625a060f';
const OTHER = '3184cd75aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const GRANT = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b'; // a v4 UUID, the live grant contract
const byId = (id) => seq.DISPATCHES.find((d) => d.id === id);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-live-'));

function receipt(suite) {
    const rows = [{ step: 'product step', verdict: 'PASS', detail: 'ok' }];
    rows.push({ step: 'run-owned cleanup', verdict: 'PASS', detail: 'deleted, zero residue' });
    return { suite, release: SHA, meta: {}, rows, nonGating: [], readback: { journeys: [], missingBindings: [] }, testStatus: 'passed' };
}

/**
 * A fake gh. `runs` maps a run id to the sequence of run JSON states the API returns (the last one repeats).
 * `dispatchOut` is what `gh workflow run` prints; `download(dir)` writes the artifact files.
 */
function fakeGh({ dispatchOut = 'https://github.com/relativityE/speaksharp/actions/runs/101\n', dispatchCode = 0, runs, download, downloadCode = 0, writeOnFailure = false, main = SHA } = {}) {
    const calls = [];
    const polls = new Map();
    const state = runs ?? { 101: [{ status: 'queued' }, { status: 'in_progress' }, { status: 'completed', conclusion: 'failure' }] };
    const gh = async (args) => {
        calls.push(args);
        if (args[0] === 'workflow') return { code: dispatchCode, stdout: dispatchOut, stderr: '' };
        if (args[0] === 'api' && args[1].endsWith('/git/ref/heads/main')) return { code: 0, stdout: `${main}\n`, stderr: '' };
        const m = /actions\/runs\/(\d+)$/.exec(args[1] ?? '');
        if (args[0] === 'api' && m) {
            const seqs = state[m[1]];
            if (!seqs) return { code: 1, stdout: '', stderr: 'HTTP 404' };
            const i = polls.get(m[1]) ?? 0;
            polls.set(m[1], i + 1);
            const s = seqs[Math.min(i, seqs.length - 1)];
            // A transient GitHub read miss on the run this dispatch returned (seen live 12-07 on J8 run 47742984197).
            if (s.notFound) return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
            if (s.serverError) return { code: 1, stdout: '', stderr: 'gh: Server Error (HTTP 500)' };
            return { code: 0, stdout: JSON.stringify({ id: Number(m[1]), path: '.github/workflows/rc-gates.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: SHA, run_attempt: 1, ...s }), stderr: '' };
        }
        if (args[0] === 'run' && args[1] === 'download') {
            const dir = args[args.indexOf('-D') + 1];
            if ((downloadCode === 0 || writeOnFailure) && download) download(dir);
            return { code: downloadCode, stdout: '', stderr: downloadCode ? 'no artifact' : '' };
        }
        return { code: 99, stdout: '', stderr: 'unexpected call' };
    };
    return { gh, calls };
}
const writeArtifact = (d, { worksheet = true } = {}) => (dir) => {
    for (const suite of Object.keys(d.suites)) {
        fs.writeFileSync(path.join(dir, `${suite}.receipt.json`), JSON.stringify(receipt(suite)));
        if (worksheet) fs.writeFileSync(path.join(dir, `${suite}.human-worksheet.md`), '# worksheet\n');
    }
};
function make(opts = {}, ghOpts = {}) {
    const f = fakeGh(ghOpts);
    const finals = [];
    const settles = [];
    const ex = createLiveExecutor({
        expectedSha: SHA, workDir: opts.workDir ?? tmp(), gh: f.gh, readServed: opts.readServed ?? (async () => SHA),
        finalize: opts.finalize ?? (async (a) => { finals.push(a); return { code: 2 }; }), sleep: async () => {},
        settle: opts.settle ?? (async (a) => { settles.push(a); return { code: 0 }; }),
        now: opts.now ?? (() => 0), deadlineMs: opts.deadlineMs ?? 60_000, pollMs: 1,
    });
    return { ex, calls: f.calls, finals, settles };
}
const argvFor = (d) => seq.dispatchArgv(d, { expectedSha: SHA, claudeGrant: GRANT });
const dispatchCalls = (calls) => calls.filter((c) => c[0] === 'workflow');

describe('live executor: binding to the dispatch', () => {
    it('dispatches once, binds the returned run id, waits for completion, downloads that run\'s own artifact and finalizes', async () => {
        const d = byId('J4.a');
        const { ex, calls, finals } = make({}, { download: writeArtifact(d) });
        const out = await ex.run(d, argvFor(d));
        expect(dispatchCalls(calls)).toHaveLength(1);
        expect(dispatchCalls(calls)[0].slice(-2)).toEqual(['-R', 'relativityE/speaksharp']);
        expect(out.runUrl).toBe('https://github.com/relativityE/speaksharp/actions/runs/101');
        expect(out.conclusion).toBe('failure');
        const dl = calls.find((c) => c[0] === 'run');
        expect(dl.slice(0, 3)).toEqual(['run', 'download', '101']);
        expect(dl[dl.indexOf('-n') + 1]).toBe(ARTIFACT);
        expect(finals.map((f) => path.basename(f.receipt)).sort()).toEqual(Object.keys(d.suites).map((s) => `${s}.receipt.json`).sort());
        expect([...out.files.keys()].filter((k) => k.endsWith('.receipt.json'))).toHaveLength(Object.keys(d.suites).length);
        // the run's red conclusion is not a verdict: the receipts are.
        const scored = run.scoreDispatch(d, out.files, SHA);
        expect(scored.stop).toBe(null);
    });

    it('J1: finalizes and settles J1.a only; J1.d is never fed to a finalizer that does not know its suite (Codex P2 on 91d82517)', async () => {
        const d = byId('J1');
        const { ex, finals, settles } = make({}, { download: writeArtifact(d) });
        await ex.run(d, argvFor(d));
        expect(finals.map((f) => path.basename(f.receipt))).toEqual(['open-mic-first-session.receipt.json']);
        expect(settles.map((f) => path.basename(f.receipt))).toEqual(['open-mic-first-session.receipt.json']);
        // G10: J1.c and J1.d are their own dispatches; neither receipt is ever fed to the finalizer.
        for (const id of ['J1.c', 'J1.d']) {
            const own = byId(id);
            const run = make({}, { download: writeArtifact(own) });
            const out = await run.ex.run(own, argvFor(own));
            expect(run.finals).toHaveLength(0);
            expect(run.settles).toHaveLength(0);
            assert.match(out.notes.join(' '), new RegExp(`${Object.keys(own.suites)[0]}: .*not registered with the RWT finalizer`));
        }
    });

    for (const [name, out, code] of [
        ['no run link', 'Created workflow_dispatch event for rc-gates.yml at main\n', 0],
        ['two different run links', 'https://github.com/relativityE/speaksharp/actions/runs/101\nhttps://github.com/relativityE/speaksharp/actions/runs/102\n', 0],
        ['a failed dispatch', 'https://github.com/relativityE/speaksharp/actions/runs/101\n', 1],
        ['another repository\'s run link', 'https://github.com/someone/else/actions/runs/101\n', 0],
    ]) {
        it(`STOPs on ${name} and never dispatches again`, async () => {
            const d = byId('J4.a');
            const { ex, calls } = make({}, { dispatchOut: out, dispatchCode: code });
            await assert.rejects(ex.run(d, argvFor(d)), /not re-dispatched/);
            expect(dispatchCalls(calls)).toHaveLength(1);
            expect(calls.some((c) => c[0] === 'run')).toBe(false);
        });
    }

    it('refuses to dispatch the same step twice in one sequence', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make({}, { download: writeArtifact(d) });
        await ex.run(d, argvFor(d));
        await assert.rejects(ex.run(d, argvFor(d)), /never repeated/);
        expect(dispatchCalls(calls)).toHaveLength(1);
    });

    it('refuses an argv that is not rc-gates.yml on main', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make();
        const bad = argvFor(d).slice(); bad[4] = 'my-branch';
        await assert.rejects(ex.run(d, bad), /refusing an argv/);
        expect(calls).toHaveLength(0);
    });

    for (const [name, patch, when] of [
        ['another workflow', { path: '.github/workflows/ci.yml' }, 'at dispatch'],
        ['another event', { event: 'push' }, 'at dispatch'],
        ['another branch', { head_branch: 'feature' }, 'at dispatch'],
        ['another head SHA', { head_sha: OTHER }, 'at dispatch'],
        ['a rerun attempt', { run_attempt: 2 }, 'at dispatch'],
    ]) {
        it(`STOPs when the bound run is ${name}`, async () => {
            const d = byId('J4.a');
            const { ex, calls } = make({}, { runs: { 101: [{ status: 'queued', ...patch }, { status: 'completed', ...patch }] }, download: writeArtifact(d) });
            await assert.rejects(ex.run(d, argvFor(d)), new RegExp(`not this dispatch's evidence`));
            expect(calls.some((c) => c[0] === 'run')).toBe(false);
        });
    }

    it('STOPs when the run was rerun before completion (attempt 2 at the end)', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make({}, { runs: { 101: [{ status: 'queued' }, { status: 'completed', run_attempt: 2 }] } });
        await assert.rejects(ex.run(d, argvFor(d)), /at completion is not this dispatch's evidence \(attempt 2\)/);
        expect(calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('STOPs at the deadline without cancelling or re-dispatching', async () => {
        const d = byId('J4.a');
        let t = 0;
        const { ex, calls } = make({ now: () => (t += 10_000), deadlineMs: 30_000 }, { runs: { 101: [{ status: 'in_progress' }] } });
        await assert.rejects(ex.run(d, argvFor(d)), /did not complete within 1 min .*not cancelled and not re-dispatched/);
        expect(calls.some((c) => c.includes('cancel'))).toBe(false);
        // the clock is read once per poll: 10 s steps against a 30 s deadline allow only a handful of polls.
        expect(calls.filter((c) => c[0] === 'api').length).toBeLessThan(6);
        expect(dispatchCalls(calls)).toHaveLength(1);
    });

    // Sam on 192afe5e: a nonzero download used to be only a note, and whatever it had already written was settled, finalized
    // and scored. A partial download that left a convincing receipt (or J8 runner log) must STOP before any of that.
    for (const id of ['J4.a', 'J8']) {
        it(`${id}: a nonzero download STOPs before settling, finalizing or scoring, even if it wrote convincing evidence`, async () => {
            const d = byId(id);
            const partial = id === 'J8'
                ? (dir) => {
                    fs.writeFileSync(path.join(dir, `${J8_SUITE}.receipt.json`), JSON.stringify(receipt(J8_SUITE)));
                    fs.writeFileSync(path.join(dir, 'j8-runner.result.log'), `J8_RUNNER_RESULT ${JSON.stringify({ exitCode: 0, legs: { 'J8.a': 'PASS', 'J8.b': 'PASS', 'J8.c': 'PASS' }, cleanup: 'complete', createJournal: 'resolved' })}\n`);
                }
                : writeArtifact(d);
            const { ex, finals, settles } = make({}, { download: partial, downloadCode: 1, writeOnFailure: true });
            await assert.rejects(ex.run(d, argvFor(d)), (e) => e instanceof ExecutorStop && /download/.test(e.message) && /exit 1/.test(e.message));
            expect(finals).toHaveLength(0);
            expect(settles).toHaveLength(0);
        });
    }

    it('never mixes evidence: a pre-existing run directory is refused', async () => {
        const d = byId('J4.a');
        const workDir = tmp();
        fs.mkdirSync(path.join(workDir, 'J4.a-101'));
        const { ex } = make({ workDir }, { download: writeArtifact(d) });
        await assert.rejects(ex.run(d, argvFor(d)), /already exists/);
    });

    it('a finalizer crash is a visible note and the raw receipt is scored; no worksheet means not finalized', async () => {
        const d = byId('J4.a');
        const a = make({ finalize: async () => ({ code: 9 }) }, { download: writeArtifact(d) });
        assert.match((await a.ex.run(d, argvFor(d))).notes.join(' '), /rwt:finalize exited 9/);
        const b = make({}, { download: writeArtifact(d, { worksheet: false }) });
        const out = await b.ex.run(d, argvFor(d));
        expect(b.finals).toHaveLength(0);
        assert.match(out.notes.join(' '), /no worksheet, not finalized/);
    });
});

// 12-07 OFF run: J8's dispatch returned run 47742984197, the at-dispatch identity read answered HTTP 404, and the sequence
// stopped with J8 HOLD while that run went on to complete. A 404 on the exact run id the dispatch returned is retried a
// bounded number of times; anything else (a persistent 404, another error, a mismatched identity) still STOPs, and nothing is
// ever re-dispatched.
describe('live executor: a transient 404 on the bound run id', () => {
    const NF = { notFound: true };
    // Sam 12-07 on 8629c389: a read started inside the deadline but answered after it was accepted. The clock below is moved
    // only by the fake gh (the read's own duration) and the fake sleep (the backoff), so each control pins one path.
    function clocked({ deadlineMs, readMs = 0, sleepMs = 5_000, runs, d }) {
        let t = 0;
        const timeouts = [];
        const f = fakeGh({ runs, download: writeArtifact(d) });
        const gh = async (args, opts) => {
            if (args[0] === 'api' && /actions\/runs\/101$/.test(args[1])) { timeouts.push(opts?.timeoutMs ?? null); t += readMs; }
            return f.gh(args, opts);
        };
        const ex = createLiveExecutor({ expectedSha: SHA, workDir: tmp(), gh, readServed: async () => SHA,
            finalize: async () => ({ code: 2 }), settle: async () => ({ code: 0 }), sleep: async () => { t += sleepMs; },
            now: () => t, deadlineMs, pollMs: 1 });
        return { ex, calls: f.calls, timeouts, advance: (ms) => { t += ms; } };
    }
    const runReads = (calls) => calls.filter((c) => c[0] === 'api' && /actions\/runs\/101$/.test(c[1]));

    it('at dispatch: two 404s then the run binds, completes and is scored; one dispatch, bounded waits', async () => {
        const d = byId('J4.a');
        const sleeps = [];
        const f = fakeGh({ runs: { 101: [NF, NF, { status: 'queued' }, { status: 'completed', conclusion: 'failure' }] }, download: writeArtifact(d) });
        const ex = createLiveExecutor({ expectedSha: SHA, workDir: tmp(), gh: f.gh, readServed: async () => SHA,
            finalize: async () => ({ code: 2 }), settle: async () => ({ code: 0 }), sleep: async (ms) => { sleeps.push(ms); },
            now: () => 0, deadlineMs: 60_000, pollMs: 1 });
        const out = await ex.run(d, argvFor(d));
        expect(out.runUrl).toBe('https://github.com/relativityE/speaksharp/actions/runs/101');
        expect(dispatchCalls(f.calls)).toHaveLength(1);
        expect(f.calls.some((c) => c[0] === 'run' && c[1] === 'download')).toBe(true);
        expect(sleeps.filter((ms) => ms === 5_000)).toHaveLength(2);
    });

    it('while polling: a 404 between in_progress and completed is recovered', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make({}, { runs: { 101: [{ status: 'queued' }, { status: 'in_progress' }, NF, { status: 'completed', conclusion: 'failure' }] }, download: writeArtifact(d) });
        const out = await ex.run(d, argvFor(d));
        expect(out.conclusion).toBe('failure');
        expect(dispatchCalls(calls)).toHaveLength(1);
    });

    it('negative control: a persistent 404 STOPs after a bounded number of reads, never re-dispatches and downloads nothing', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make({}, { runs: { 101: [NF] }, download: writeArtifact(d) });
        await assert.rejects(ex.run(d, argvFor(d)), (e) => e instanceof ExecutorStop && /HTTP 404/.test(e.message) && /4 reads/.test(e.message));
        expect(calls.filter((c) => c[0] === 'api' && /actions\/runs\/101$/.test(c[1]))).toHaveLength(4);
        expect(dispatchCalls(calls)).toHaveLength(1);
        expect(calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('negative control: any other read error STOPs at once (no retry)', async () => {
        const d = byId('J4.a');
        const { ex, calls } = make({}, { runs: { 101: [{ serverError: true }, { status: 'completed' }] }, download: writeArtifact(d) });
        await assert.rejects(ex.run(d, argvFor(d)), /HTTP 500/);
        expect(calls.filter((c) => c[0] === 'api' && /actions\/runs\/101$/.test(c[1]))).toHaveLength(1);
        expect(dispatchCalls(calls)).toHaveLength(1);
    });

    it('negative control: a run that answers after a 404 with another identity STOPs before binding, after one dispatch', async () => {
        const d = byId('J4.a');
        const logs = [];
        const f = fakeGh({ runs: { 101: [NF, { status: 'queued', head_sha: OTHER }] }, download: writeArtifact(d) });
        const ex = createLiveExecutor({ expectedSha: SHA, workDir: tmp(), gh: f.gh, readServed: async () => SHA,
            finalize: async () => ({ code: 2 }), settle: async () => ({ code: 0 }), sleep: async () => {},
            now: () => 0, deadlineMs: 60_000, pollMs: 1, log: (m) => logs.push(m) });
        await assert.rejects(ex.run(d, argvFor(d)), /at dispatch is not this dispatch's evidence \(head 3184cd75aaaa\)/);
        expect(logs.some((m) => /bound to/.test(m))).toBe(false);
        expect(logs.some((m) => /HTTP 404, reading the same run again/.test(m))).toBe(true);
        expect(dispatchCalls(f.calls)).toHaveLength(1);
        expect(f.calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('negative control: the 404 recovery stays inside the run deadline (no read that would pass it)', async () => {
        const d = byId('J4.a');
        // deadline 10 s; the first read takes 6 s and 404s, and 6 s + the 5 s backoff reaches the deadline.
        const { ex, calls } = clocked({ deadlineMs: 10_000, readMs: 6_000, d, runs: { 101: [NF, { status: 'completed' }] } });
        await assert.rejects(ex.run(d, argvFor(d)), /another read would pass the run's 10 s deadline; not re-dispatched/);
        expect(runReads(calls)).toHaveLength(1);
        expect(dispatchCalls(calls)).toHaveLength(1);
        expect(calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('negative control: a valid 200 that returns after the deadline is not used (slow read), one dispatch, no artifact read', async () => {
        const d = byId('J4.a');
        // deadline 10 s from dispatch; each read takes 11 s, so even the identity read answers after the cutoff.
        const { ex, calls } = clocked({ deadlineMs: 10_000, readMs: 11_000, d, runs: { 101: [{ status: 'completed', conclusion: 'failure' }] } });
        await assert.rejects(ex.run(d, argvFor(d)), /did not complete within 0 min \(the read returned at or after the deadline \(gh exit 0\); its answer is not used\); not cancelled and not re-dispatched/);
        expect(runReads(calls)).toHaveLength(1);
        expect(dispatchCalls(calls)).toHaveLength(1);
        expect(calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('negative control: an overslept 404 backoff passes the deadline, so no read is made after the sleep', async () => {
        const d = byId('J4.a');
        // deadline 10 s; the first read 404s at 0 s, the backoff check (0 + 5 < 10) allows a sleep, which oversleeps to 12 s.
        const { ex, calls } = clocked({ deadlineMs: 10_000, sleepMs: 12_000, d, runs: { 101: [NF, { status: 'completed' }] } });
        await assert.rejects(ex.run(d, argvFor(d)), /the deadline passed before the read\); not cancelled and not re-dispatched/);
        expect(runReads(calls)).toHaveLength(1);
        expect(dispatchCalls(calls)).toHaveLength(1);
        expect(calls.some((c) => c[0] === 'run')).toBe(false);
    });

    it('each read\'s subprocess is capped to the remaining time (and to the 120 s default bound)', async () => {
        const d = byId('J4.a');
        const { ex, timeouts } = clocked({ deadlineMs: 30_000, readMs: 4_000, d, runs: { 101: [NF, { status: 'in_progress' }, { status: 'completed', conclusion: 'failure' }] } });
        await ex.run(d, argvFor(d));
        // reads start at 0 s, 9 s (4 s read + 5 s backoff) and 13 s against a 30 s deadline.
        expect(timeouts).toEqual([30_000, 21_000, 17_000]);
        const long = clocked({ deadlineMs: 120 * 60_000, d, runs: { 101: [{ status: 'completed', conclusion: 'failure' }] } });
        await long.ex.run(d, argvFor(d));
        expect(long.timeouts).toEqual([120_000, 120_000]);
    });
});

describe('live executor: preflight', () => {
    it('reports the served release and main head; an unreadable main is null (which runSequence treats as drift)', async () => {
        expect(await make().ex.preflight()).toEqual({ served: SHA, main: SHA });
        expect(await make({ readServed: async () => OTHER }).ex.preflight()).toEqual({ served: OTHER, main: SHA });
        expect((await make({}, { main: 'not-a-sha' }).ex.preflight()).main).toBe(null);
    });

    it('needs the exact SHA and an absolute work directory', () => {
        assert.throws(() => createLiveExecutor({ expectedSha: 'd4e50f40', workDir: tmp() }), /40-hex/);
        assert.throws(() => createLiveExecutor({ expectedSha: SHA, workDir: 'relative/dir' }), /absolute/);
    });
});

describe('runSequence with an executor fault', () => {
    it('an executor STOP holds that step, leaves every later leg NOT RUN and dispatches nothing more', async () => {
        const dispatched = [];
        const executor = {
            preflight: async () => ({ served: SHA, main: SHA }),
            run: async (d) => { dispatched.push(d.id); if (d.id === 'J4.a') throw new Error('J4.a: the dispatch did not return exactly one run link'); return { runUrl: 'x', files: new Map() }; },
        };
        // Every dispatch before J4 returns no receipts (a STOP of its own), so give J1..J3.b clean artifacts instead.
        const clean = (d) => { const m = new Map(); for (const s of Object.keys(d.suites)) m.set(`${s}.receipt.json`, JSON.stringify(receipt(s))); return m; };
        executor.run = async (d) => { dispatched.push(d.id); if (d.id === 'J4.a') throw new Error('J4.a: the dispatch did not return exactly one run link'); return { runUrl: 'x', files: clean(d) }; };
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor });
        expect(dispatched).toEqual(['J1', 'J1.c', 'J1.d', 'J3.a', 'J3.b', 'J4.a']);
        assert.match(res.stopped, /^J4\.a: executor: J4\.a: the dispatch did not return exactly one run link/);
        expect(res.verdicts.get('J4.a').outcome).toBe('HOLD');
        expect(res.verdicts.get('J4.b').outcome).toBe('NOT RUN');
        for (const leg of ['J5.a', 'J6', 'J7.b']) expect(res.verdicts.get(leg).outcome).toBe('NOT RUN');
    });

    it('a preflight fault stops before any dispatch', async () => {
        let n = 0;
        const executor = { preflight: async () => { throw new Error('production-unreadable'); }, run: async () => { n += 1; return {}; } };
        const res = await run.runSequence({ expectedSha: SHA, claudeGrant: GRANT, executor });
        expect(n).toBe(0);
        assert.match(res.stopped, /^J1: preflight: production-unreadable/);
        expect(res.verdicts.get('J1.a').outcome).toBe('NOT RUN');
    });
});

// Codex P2 on c85ff7fe (two findings): J8's evidence is its own job's artifact; and the readback must be settled into the score
// while the human worksheet is still blank.
describe('live executor: J8 artifact and automated readback settlement', () => {
    it('J8 downloads rwt-j8-runner-attempt-1 from the bound run, never the Gate 3 artifact, and runs no finalizer on it', async () => {
        const d = byId('J8');
        const line = `J8_RUNNER_RESULT ${JSON.stringify({ exitCode: 0, legs: { 'J8.a': 'PASS', 'J8.b': 'PASS', 'J8.c': 'PASS' }, cleanup: 'complete', createJournal: 'resolved' })}`;
        const { ex, calls, finals, settles } = make({}, { download: (dir) => {
            fs.writeFileSync(path.join(dir, `${J8_SUITE}.receipt.json`), JSON.stringify(receipt(J8_SUITE)));
            fs.writeFileSync(path.join(dir, 'j8-runner.result.log'), `${line}\n`);
        } });
        const out = await ex.run(d, seq.dispatchArgv(d, { expectedSha: SHA }));
        const dl = calls.find((c) => c[0] === 'run');
        expect(J8_ARTIFACT).toBe('rwt-j8-runner-attempt-1');
        expect(dl[dl.indexOf('-n') + 1]).toBe(J8_ARTIFACT);
        expect(out.artifact).toBe(J8_ARTIFACT);
        expect(finals).toHaveLength(0);
        expect(settles).toHaveLength(0);
        expect(out.files.get('j8-runner.result.log')).toContain('J8_RUNNER_RESULT');
        const scored = run.scoreDispatch(d, out.files, SHA);
        expect(scored.stop).toBe(null);
        expect(scored.legs.get('J8.b').outcome).toBe('PASS');
    });

    it('settles every receipt\'s automated rows with its readback, and the settlement file reaches the scorer', async () => {
        const d = byId('J3.a');
        const suite = 'focus-points-session';
        const { ex, settles } = make({ settle: async (a) => {
            settles.push(a);
            fs.writeFileSync(a.out, JSON.stringify({ suite, settled: true }));
            return { code: 0 };
        } }, { download: (dir) => {
            writeArtifact(d)(dir);
            fs.writeFileSync(path.join(dir, `${suite}.readback-verdicts.json`), JSON.stringify({ suite, release: SHA, journeys: [], missingBindings: [] }));
        } });
        const settlesRef = settles;
        const out = await ex.run(d, argvFor(d));
        expect(settlesRef).toHaveLength(1);
        expect(path.basename(settlesRef[0].receipt)).toBe(`${suite}.receipt.json`);
        expect(path.basename(settlesRef[0].readback)).toBe(`${suite}.readback-verdicts.json`);
        expect(path.basename(settlesRef[0].out)).toBe(`${suite}.automated.json`);
        expect(JSON.parse(out.files.get(`${suite}.automated.json`))).toEqual({ suite, settled: true });
    });

    it('a failed settlement is a note, not a verdict: the raw receipt is scored', async () => {
        const d = byId('J4.a');
        const { ex } = make({ settle: async () => ({ code: 1 }) }, { download: writeArtifact(d) });
        const out = await ex.run(d, argvFor(d));
        expect(out.notes.join(' ')).toContain('automated readback settlement');
        expect([...out.files.keys()].some((k) => k.endsWith('.automated.json'))).toBe(false);
    });

    it('the shared artifact reader keeps only evidence files', () => {
        const dir = tmp();
        for (const f of ['a.receipt.json', 'a.final.json', 'a.readback-verdicts.json', 'a.automated.json', 'j8-runner.result.log', 'a.human-worksheet.md', 'notes.txt'])
            fs.writeFileSync(path.join(dir, f), '{}');
        expect([...readArtifactDir(dir).keys()].sort()).toEqual(['a.automated.json', 'a.final.json', 'a.readback-verdicts.json', 'a.receipt.json', 'j8-runner.result.log']);
    });
});
