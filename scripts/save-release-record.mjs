#!/usr/bin/env node
// Release-docs step: save one automatic release record verbatim in Git, where it outlives the 1-day Actions run.
//   node scripts/save-release-record.mjs --run=<release-record run id>   download that run's record and save it
//   node scripts/save-release-record.mjs --from=<release-record.json>    save an already-downloaded record
//   node scripts/save-release-record.mjs --check=<release-record.json>   validate only (the workflow uses this)
// It writes product_release/release-records/<sha>-<phase>[-hold]-<UTC time>.json byte for byte (one file per attempt),
// refuses an invalid record and never overwrites a saved one. It commits nothing: the file goes into the release docs update PR.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RELEASE_RECORDS_DIR, validateReleaseRecordFile } from './lib/releaseRecordFile.mjs';

const usage = 'Usage: node scripts/save-release-record.mjs --run=<id> | --from=<file> | --check=<file>\n';

// Downloads the run's single release-record artifact with the GitHub CLI (an authenticated read).
function downloadRunRecord(runId) {
    const dir = mkdtempSync(join(tmpdir(), 'release-record-'));
    execFileSync('gh', ['run', 'download', runId, '--repo', 'relativityE/speaksharp', '--pattern', 'release-record-*', '--dir', dir],
        { stdio: ['ignore', 'ignore', 'inherit'] });
    const found = readdirSync(dir, { recursive: true }).filter(name => String(name).endsWith('release-record.json'));
    if (found.length !== 1) throw new Error(`expected one release-record.json in run ${runId}, found ${found.length}`);
    return readFileSync(join(dir, String(found[0])), 'utf8');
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

export function runSaveReleaseRecord(args, { root = process.cwd(), download = downloadRunRecord } = {}) {
    const [, mode, value] = /^--(run|from|check)=(.+)$/.exec(args[0] ?? '') ?? [];
    if (!mode || args.length !== 1 || (mode === 'run' && !/^\d+$/.test(value))) return { exitCode: 2, output: usage };
    let text;
    try {
        text = mode === 'run' ? download(value) : readFileSync(value, 'utf8');
    } catch (error) {
        return { exitCode: 2, output: `Cannot read the record: ${error.message}\n` };
    }
    if (mode === 'check') {
        const result = validateReleaseRecordFile(text);
        return result.ok
            ? { exitCode: 0, output: `Valid ${result.version} record: ${result.fileName}\n` }
            : { exitCode: 1, output: `Invalid: ${result.errors.join('; ')}\n` };
    }
    return saveReleaseRecord(text, root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { exitCode, output } = runSaveReleaseRecord(process.argv.slice(2));
    (exitCode === 0 ? process.stdout : process.stderr).write(output);
    process.exitCode = exitCode;
}
