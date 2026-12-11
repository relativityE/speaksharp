#!/usr/bin/env node
// Release-docs step: save one automatic release record verbatim in Git, where it outlives the 1-day Actions run.
//   node scripts/save-release-record.mjs --run=<release-record run id> [--attempt=<n>]   verify, download and save
//   node scripts/save-release-record.mjs --check=<release-record.json>                   validate only (the workflow uses this)
// Before writing, it reads GitHub to prove the record came from this repository's release-record.yml on main, from
// the exact run and attempt the record names, and that the CI run it cites is this repository's ci.yml push on main
// at the record's SHA. It writes product_release/release-records/<sha>-<phase>[-hold]-run<id>-<attempt>.json byte
// for byte, refuses an invalid or unproven record and never overwrites a saved one. It commits nothing: the file goes
// into the release-docs update PR. There is no save from a local file, so every saved record has this provenance.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RELEASE_RECORDS_DIR, validateReleaseRecordFile } from './lib/releaseRecordFile.mjs';

const REPOSITORY = 'relativityE/speaksharp';
const usage = 'Usage: node scripts/save-release-record.mjs --run=<id> [--attempt=<n>] | --check=<file>\n';

// Authenticated GitHub reads with the GitHub CLI. The run attempt's metadata, then the attempt's own artifact.
function readRunAttempt(runId, attempt) {
    const path = attempt === undefined
        ? `repos/${REPOSITORY}/actions/runs/${runId}`
        : `repos/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}`;
    return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
}
export function downloadRecord(runId, attempt, token) {
    if (![runId, attempt].every(id => Number.isSafeInteger(id) && id > 0)) throw new Error('invalid record run identity');
    const dir = mkdtempSync(join(tmpdir(), 'release-record-'));
    try {
        execFileSync('gh', ['run', 'download', String(runId), '--repo', REPOSITORY, '--name', `release-record-${runId}-${attempt}`,
            '--dir', dir], { timeout: 20_000, env: token ? { ...process.env, GH_TOKEN: token } : process.env,
            stdio: ['ignore', 'ignore', 'pipe'] });
        const found = readdirSync(dir, { withFileTypes: true });
        if (found.length !== 1 || found[0].name !== 'release-record.json' || !found[0].isFile()) {
            throw new Error('expected one regular release-record.json in artifact');
        }
        return readFileSync(join(dir, 'release-record.json'), 'utf8');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const fromThisRepoOnMain = (run) => run?.repository?.full_name === REPOSITORY
    && run?.head_repository?.full_name === REPOSITORY && run?.head_branch === 'main';

// Pure provenance check. `recordRun` and `ciRun` are GitHub's run-attempt objects. Returns a list of problems.
export function provenanceProblems(record, recordRun, ciRun) {
    const problems = [];
    const hold = record.state === 'HOLD';
    if (recordRun?.path !== '.github/workflows/release-record.yml' || !fromThisRepoOnMain(recordRun)
        || !['workflow_run', 'workflow_dispatch'].includes(recordRun?.event) || recordRun?.status !== 'completed') {
        problems.push('the artifact is not from a completed release-record.yml run on main in this repository');
    }
    if (record.recordRun?.runId !== recordRun?.id || record.recordRun?.attempt !== recordRun?.run_attempt) {
        problems.push('the record names a different release-record run or attempt');
    }
    // A record that is not HOLD was read with main at its SHA, so the run that wrote it started at that SHA.
    if (!hold && recordRun?.head_sha !== record.releaseSha) problems.push('the release-record run is not at the record SHA');
    if (record.ci) {
        if (ciRun?.path !== '.github/workflows/ci.yml' || !fromThisRepoOnMain(ciRun) || ciRun?.event !== 'push'
            || ciRun?.id !== record.ci.runId || ciRun?.run_attempt !== record.ci.attempt || ciRun?.head_sha !== record.releaseSha) {
            problems.push('the cited CI run is not this repository\'s ci.yml push on main at the record SHA');
        }
        if (!hold && ciRun?.conclusion !== 'success') problems.push('the cited CI run did not succeed');
    }
    return problems;
}

export function saveReleaseRecord(text, root = process.cwd()) {
    const result = validateReleaseRecordFile(text);
    if (!result.ok) return { exitCode: 1, output: `Refused: ${result.errors.join('; ')}\n` };
    const dir = join(root, RELEASE_RECORDS_DIR);
    const target = join(dir, result.fileName);
    if (existsSync(target)) return { exitCode: 1, output: `Refused: ${RELEASE_RECORDS_DIR}/${result.fileName} is already saved\n` };
    mkdirSync(dir, { recursive: true });
    writeFileSync(target, text, { flag: 'wx' });
    return { exitCode: 0, output: `Saved ${RELEASE_RECORDS_DIR}/${result.fileName} (${result.version})\n` };
}

function parse(args) {
    const options = {};
    for (const arg of args) {
        const [, key, value] = /^--(run|attempt|check)=(.+)$/.exec(arg) ?? [];
        if (!key || key in options) return null;
        options[key] = value;
    }
    if (options.check) return Object.keys(options).length === 1 ? options : null;
    if (!/^[1-9]\d*$/.test(options.run ?? '') || (options.attempt !== undefined && !/^[1-9]\d*$/.test(options.attempt))) return null;
    return { run: Number(options.run), attempt: options.attempt === undefined ? undefined : Number(options.attempt) };
}

export function runSaveReleaseRecord(args, { root = process.cwd(), readRun = readRunAttempt, download = downloadRecord } = {}) {
    const options = parse(args);
    if (!options) return { exitCode: 2, output: usage };
    if (options.check) {
        let text;
        try { text = readFileSync(options.check, 'utf8'); } catch (error) {
            return { exitCode: 2, output: `Cannot read the record: ${error.message}\n` };
        }
        const result = validateReleaseRecordFile(text);
        return result.ok
            ? { exitCode: 0, output: `Valid ${result.version} record: ${result.fileName}\n` }
            : { exitCode: 1, output: `Invalid: ${result.errors.join('; ')}\n` };
    }
    let text, record, recordRun, ciRun;
    try {
        recordRun = readRun(options.run, options.attempt);
        text = download(options.run, recordRun.run_attempt);
        const result = validateReleaseRecordFile(text);
        if (!result.ok || result.version !== 'v2') {
            return { exitCode: 1, output: `Refused: ${result.ok ? 'only v2 records are saved from a run' : result.errors.join('; ')}\n` };
        }
        record = JSON.parse(text).record;
        if (record.ci) ciRun = readRun(record.ci.runId, record.ci.attempt);
    } catch (error) {
        return { exitCode: 2, output: `Cannot read the run or its record: ${error.message}\n` };
    }
    const problems = provenanceProblems(record, recordRun, ciRun);
    if (problems.length) return { exitCode: 1, output: `Refused: ${problems.join('; ')}\n` };
    return saveReleaseRecord(text, root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, output } = runSaveReleaseRecord(process.argv.slice(2));
    (exitCode === 0 ? process.stdout : process.stderr).write(output);
    process.exitCode = exitCode;
}
