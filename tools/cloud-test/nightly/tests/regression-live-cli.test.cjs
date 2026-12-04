"use strict";
// The live CLI's REAL entry point (`node regression-run.cjs live ...`), offline. Every external call goes through the preloaded
// fake transport (tests/fixtures/fake-live-transport.cjs): nothing real is dispatched, read or finalized. Codex P1 on c85ff7fe:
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
const PRELOAD = path.join(__dirname, 'fixtures', 'fake-live-transport.cjs');

function runCli() {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-cli-'));
    const workDir = path.join(scratch, 'run');
    const logFile = path.join(scratch, 'transport.jsonl');
    fs.writeFileSync(logFile, '');
    const r = spawnSync(process.execPath, ['--require', PRELOAD, path.join(NIGHTLY, 'regression-run.cjs'), 'live', '--sha', SHA,
        '--work-dir', workDir, '--ack', 'NIGHTLY-J1-J9-LIVE', '--claude-grant', 'grant-cli-1'],
    { cwd: NIGHTLY, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, FAKE_SHA: SHA, FAKE_TRANSPORT_LOG: logFile } });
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
        const planned = seq.buildPlan({ mode: 'rehearsal', claudeGrant: 'grant-cli-1' }).steps.filter((s) => s.kind === 'dispatch').map((s) => s.id);
        expect(verdicts.order).toEqual(planned);
        expect(verdicts.stopped).toBe(null);
        // Reached scoring: a dispatched leg's verdict came from its receipt, not from a stop.
        expect(verdicts.verdicts['J4.a'].outcome).toBe('PASS');
        expect(verdicts.verdicts['J1.a'].outcome).toBe('PASS');
        expect(fs.existsSync(path.join(workDir, 'report.md'))).toBe(true);
        // Exactly one dispatch per planned step, each through the fake `gh`; production was read only through the fake fetch.
        expect(calls.filter((c) => c.kind === 'gh' && c.args[0] === 'workflow')).toHaveLength(planned.length);
        expect(calls.some((c) => c.kind === 'fetch')).toBe(true);
        // Each receipt went through the automated readback settlement (faked here), and a failed settlement is only a note.
        expect(calls.filter((c) => c.kind === 'tsx').length).toBeGreaterThan(0);
    });
});
