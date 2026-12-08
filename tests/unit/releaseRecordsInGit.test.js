// @vitest-environment node
// Acceptance: every saved release record is readable from Git alone, after GitHub has deleted the Actions run.
// No network, no artifact download: only the files under product_release/release-records/.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';
import { RELEASE_RECORDS_DIR, V1_SEED_FILE, validateReleaseRecordFile } from '../../scripts/lib/releaseRecordFile.mjs';
import { provenanceProblems, runSaveReleaseRecord, saveReleaseRecord } from '../../scripts/save-release-record.mjs';

const files = readdirSync(RELEASE_RECORDS_DIR).filter(name => !name.startsWith('.'));
const read = (name) => readFileSync(join(RELEASE_RECORDS_DIR, name), 'utf8');

describe('saved release records (Git only)', () => {
    it('the directory holds only record files keyed by SHA, phase and record run attempt, and the first record', () => {
        expect(files).toContain(V1_SEED_FILE);
        for (const name of files) expect(name).toMatch(/^[0-9a-f]{40}-(candidate|live)(-hold)?-run[1-9]\d*-[1-9]\d*\.json$/);
    });

    it.each(files)('%s is a valid record, saved under its own name', (name) => {
        const result = validateReleaseRecordFile(read(name));
        expect(result.errors).toEqual([]);
        expect(result.fileName).toBe(name);
        const { record } = JSON.parse(read(name));
        expect(name.startsWith(record.releaseSha)).toBe(true);
        expect(record.observedAt).toMatch(/Z$/);
        expect(record.ci === null || (record.ci.runId > 0 && record.ci.attempt > 0)).toBe(true);
        // v2 carries what the expired run can no longer show: its own run and attempt (the file name), both safety
        // checks as observed and every required job. Only the pre-v2 seed lacks them, and it is never v2 proof.
        const v2 = result.version === 'v2';
        expect(v2 || name === V1_SEED_FILE).toBe(true);
        expect(v2 ? name.endsWith(`-run${record.recordRun.runId}-${record.recordRun.attempt}.json`) : true).toBe(true);
        expect(v2 ? Object.keys(record.controls).sort() : null).toEqual(v2 ? ['edgeWithoutReceipt', 'staleSha'] : null);
        expect(v2 ? record.requiredJobs.map(job => job.name) : null).toEqual(v2 ? REQUIRED_RELEASE_JOBS : null);
    });

    it('the first automatic record is preserved as-is: main 192977d2 candidate, CI 47948184057/1, pre-v2', () => {
        const text = read(V1_SEED_FILE);
        expect(V1_SEED_FILE).toBe('192977d2f7358c67181d93ac790a8c25ad43db41-candidate-run47950790700-1.json');
        expect(validateReleaseRecordFile(text).version).toBe('pre-v2');
        const { state, record } = JSON.parse(text);
        expect(state).toBe('CANDIDATE');
        expect(record.schemaVersion).toBe(1);
        expect(record.releaseSha).toBe('192977d2f7358c67181d93ac790a8c25ad43db41');
        expect(record.ci).toMatchObject({ runId: 47948184057, attempt: 1 });
        expect(record.observedAt).toBe('2026-12-08T00:07:28.702Z');
        // Nothing was filled in after the fact.
        for (const field of ['phase', 'requiredJobs', 'controls', 'recordRun']) expect(field in record).toBe(false);
    });
});

// A valid v2 record and a set of broken copies. Each broken copy must be refused.
const sha = 'c'.repeat(40);
const jobs = (conclusion, except = {}) => REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: except[name] ?? conclusion }));
const unverifiedProduction = { frontend: { state: 'UNVERIFIED' }, edge: { state: 'UNVERIFIED' }, schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } };
const v2 = (overrides = {}, recordOverrides = {}) => {
    const record = {
        schemaVersion: 2, state: 'CANDIDATE', phase: 'candidate', operation: 'frontend', releaseSha: sha,
        observedAt: '2026-12-08T01:00:00.000Z',
        ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 5, attempt: 1 },
        requiredJobs: jobs('success'),
        production: unverifiedProduction,
        acceptance: 'NOT_EVALUATED',
        recordRun: { workflow: 'release-record.yml', runId: 900, attempt: 1 },
        controls: { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' },
        ...recordOverrides,
    };
    return JSON.stringify({ state: record.state, record, ...overrides }) + '\n';
};
const hold = (recordOverrides = {}) => v2({}, { state: 'HOLD', reason: 'required_job_not_passed', ...recordOverrides });

describe('the validator refuses anything a saved record must not be', () => {
    it('accepts a complete CANDIDATE, VERIFIED_LIVE and HOLD (failed, missing or unread jobs; unverified checks)', () => {
        expect(validateReleaseRecordFile(v2()).errors).toEqual([]);
        expect(validateReleaseRecordFile(v2()).fileName).toBe(`${sha}-candidate-run900-1.json`);
        expect(validateReleaseRecordFile(v2({}, { state: 'VERIFIED_LIVE', phase: 'live',
            production: { ...unverifiedProduction, frontend: { state: 'VERIFIED', sha, source: 'https://speaksharp-public.vercel.app' } } })).errors).toEqual([]);
        const held = validateReleaseRecordFile(hold({ requiredJobs: jobs('success', { build: 'failure', 'e2e-shard-1': 'missing' }) }));
        expect(held.errors).toEqual([]);
        expect(held.fileName).toBe(`${sha}-candidate-hold-run900-1.json`);
        expect(validateReleaseRecordFile(hold({ ci: null, requiredJobs: jobs('unread'), reason: 'main_not_at_sha' })).errors).toEqual([]);
        expect(validateReleaseRecordFile(hold({ reason: 'ci_unreadable', ci: null, requiredJobs: jobs('unread'),
            controls: { staleSha: 'UNVERIFIED', edgeWithoutReceipt: 'HELD' } })).errors).toEqual([]);
        // The same SHA can hold first and verify later: each attempt has its own file.
        expect(validateReleaseRecordFile(v2({}, { recordRun: { workflow: 'release-record.yml', runId: 900, attempt: 2 } })).fileName)
            .toBe(`${sha}-candidate-run900-2.json`);
    });

    it.each([
        ['a missing required job', v2({}, { requiredJobs: jobs('success').slice(1) })],
        ['a HOLD with no job list', hold({ requiredJobs: [] })],
        ['jobs out of order', v2({}, { requiredJobs: jobs('success').reverse() })],
        ['a failed job on a CANDIDATE', v2({}, { requiredJobs: jobs('success', { build: 'failure' }) })],
        ['an unread job on a CANDIDATE', v2({}, { requiredJobs: jobs('success', { build: 'unread' }) })],
        ['an unknown job result', hold({ requiredJobs: jobs('success', { build: 'fine' }) })],
        ['a safety check not held', v2({}, { controls: { staleSha: 'NOT_HELD', edgeWithoutReceipt: 'HELD' } })],
        ['a safety check not verified on a CANDIDATE', v2({}, { controls: { staleSha: 'HELD', edgeWithoutReceipt: 'UNVERIFIED' } })],
        ['no safety checks', v2({}, { controls: undefined })],
        ['no record run', v2({}, { recordRun: undefined })],
        ['a record run from another workflow', v2({}, { recordRun: { workflow: 'ci.yml', runId: 900, attempt: 1 } })],
        ['a record run without an attempt', v2({}, { recordRun: { workflow: 'release-record.yml', runId: 900, attempt: 0 } })],
        ['a short SHA', v2({}, { releaseSha: sha.slice(1) })],
        ['a HOLD without a reason', hold({ reason: undefined })],
        ['a HOLD with an unknown reason', hold({ reason: 'looked fine' })],
        ['a CANDIDATE with a reason', v2({}, { reason: 'ci_run_not_green' })],
        ['a CANDIDATE without CI', v2({}, { ci: null })],
        ['a CI run that is not a main push', v2({}, { ci: { workflow: 'ci.yml', event: 'pull_request', branch: 'main', runId: 5, attempt: 1 } })],
        ['an unsanitized extra field', v2({}, { ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 5, attempt: 1, token: 'x' } })],
        ['an extra top-level field', v2({ logs: 'x' })],
        ['a verified Edge', v2({}, { production: { ...unverifiedProduction, edge: { state: 'VERIFIED' } } })],
        ['a live record with an unverified frontend', v2({}, { state: 'VERIFIED_LIVE', phase: 'live' })],
        ['a mismatched top-level state', v2({ state: 'VERIFIED_LIVE' })],
        ['acceptance claimed', v2({}, { acceptance: 'PASS' })],
        ['a local time', v2({}, { observedAt: '2026-12-08 01:00' })],
        ['a HOLD with no SHA (cannot be filed)', hold({ releaseSha: null })],
        ['a v1 record for any other commit', read(V1_SEED_FILE).replaceAll('192977d2f7358c67181d93ac790a8c25ad43db41', sha)],
        ['not JSON', 'nope'],
    ])('refuses %s', (_label, text) => {
        expect(validateReleaseRecordFile(text).ok).toBe(false);
    });
});

// GitHub's run-attempt objects as `gh api repos/.../actions/runs/<id>/attempts/<n>` returns them (fields used only).
const recordRunApi = (overrides = {}) => ({
    id: 900, run_attempt: 1, path: '.github/workflows/release-record.yml', event: 'workflow_run', status: 'completed',
    head_branch: 'main', head_sha: sha, repository: { full_name: 'relativityE/speaksharp' },
    head_repository: { full_name: 'relativityE/speaksharp' }, ...overrides,
});
const ciRunApi = (overrides = {}) => ({
    id: 5, run_attempt: 1, path: '.github/workflows/ci.yml', event: 'push', status: 'completed', conclusion: 'success',
    head_branch: 'main', head_sha: sha, repository: { full_name: 'relativityE/speaksharp' },
    head_repository: { full_name: 'relativityE/speaksharp' }, ...overrides,
});
const github = ({ recordRun = recordRunApi(), ciRun = ciRunApi(), text = v2() } = {}) => {
    const reads = [];
    return {
        reads,
        readRun: (id, attempt) => { reads.push([id, attempt]); return id === 900 ? recordRun : ciRun; },
        download: (id, attempt) => { reads.push(['download', id, attempt]); return text; },
    };
};

describe('the release-docs save step', () => {
    it('saves byte for byte, refuses an overwrite and refuses an invalid record', () => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const text = v2();
        expect(saveReleaseRecord(text, root)).toEqual({ exitCode: 0, output: `Saved ${RELEASE_RECORDS_DIR}/${sha}-candidate-run900-1.json (v2)\n` });
        expect(readFileSync(join(root, RELEASE_RECORDS_DIR, `${sha}-candidate-run900-1.json`), 'utf8')).toBe(text);
        expect(saveReleaseRecord(text, root).exitCode).toBe(1);
        expect(saveReleaseRecord(v2({}, { releaseSha: sha.slice(1) }), root).exitCode).toBe(1);
        expect(readdirSync(join(root, RELEASE_RECORDS_DIR))).toEqual([`${sha}-candidate-run900-1.json`]);
    });

    it('--run verifies the record run and the cited CI run with GitHub, then saves the attempt\'s own artifact', () => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const gh = github();
        expect(runSaveReleaseRecord(['--run=900'], { root, ...gh }).exitCode).toBe(0);
        expect(gh.reads).toEqual([[900, undefined], ['download', 900, 1], [5, 1]]);
        expect(readdirSync(join(root, RELEASE_RECORDS_DIR))).toEqual([`${sha}-candidate-run900-1.json`]);
        // A HOLD from another attempt of the same run, for the same SHA, is a second file beside the first.
        const holdGh = github({ recordRun: recordRunApi({ run_attempt: 2 }), ciRun: ciRunApi({ conclusion: 'failure' }),
            text: hold({ recordRun: { workflow: 'release-record.yml', runId: 900, attempt: 2 } }) });
        expect(runSaveReleaseRecord(['--run=900', '--attempt=2'], { root, ...holdGh }).exitCode).toBe(0);
        expect(holdGh.reads[0]).toEqual([900, 2]);
        expect(readdirSync(join(root, RELEASE_RECORDS_DIR)).sort()).toEqual([`${sha}-candidate-hold-run900-2.json`, `${sha}-candidate-run900-1.json`]);
    });

    it.each([
        ['another workflow\'s artifact', { recordRun: recordRunApi({ path: '.github/workflows/ci.yml' }) }],
        ['a run in another repository', { recordRun: recordRunApi({ repository: { full_name: 'someone/speaksharp' } }) }],
        ['a run from a fork', { recordRun: recordRunApi({ head_repository: { full_name: 'someone/speaksharp' } }) }],
        ['a run on another branch', { recordRun: recordRunApi({ head_branch: 'feature' }) }],
        ['a pull_request-triggered run', { recordRun: recordRunApi({ event: 'pull_request' }) }],
        ['a run still in progress', { recordRun: recordRunApi({ status: 'in_progress' }) }],
        ['a record naming another run', { text: v2({}, { recordRun: { workflow: 'release-record.yml', runId: 901, attempt: 1 } }) }],
        ['a record naming another attempt', { recordRun: recordRunApi({ run_attempt: 2 }) }],
        ['a candidate written at another SHA', { recordRun: recordRunApi({ head_sha: 'd'.repeat(40) }) }],
        ['a CI run at another SHA', { ciRun: ciRunApi({ head_sha: 'd'.repeat(40) }) }],
        ['a CI run that was a pull request', { ciRun: ciRunApi({ event: 'pull_request' }) }],
        ['a CI run from another workflow', { ciRun: ciRunApi({ path: '.github/workflows/release-record.yml' }) }],
        ['a CI run of another attempt', { ciRun: ciRunApi({ run_attempt: 2 }) }],
        ['a candidate citing a CI run that failed', { ciRun: ciRunApi({ conclusion: 'failure' }) }],
        ['a pre-v2 record from a run', { text: read(V1_SEED_FILE) }],
        ['an invalid record', { text: v2({}, { controls: { staleSha: 'UNVERIFIED', edgeWithoutReceipt: 'HELD' } }) }],
    ])('--run refuses %s and writes nothing', (_label, options) => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const result = runSaveReleaseRecord(['--run=900'], { root, ...github(options) });
        expect(result.exitCode).toBe(1);
        expect(result.output).toMatch(/^Refused: /);
        expect(readdirSync(root)).toEqual([]);
    });

    it('a HOLD needs no green CI and no SHA match on the record run, but its cited CI run must still be the real one', () => {
        const record = JSON.parse(hold({ reason: 'main_not_at_sha' })).record;
        expect(provenanceProblems(record, recordRunApi({ head_sha: 'd'.repeat(40) }), ciRunApi({ conclusion: 'failure' }))).toEqual([]);
        expect(provenanceProblems(record, recordRunApi(), ciRunApi({ head_sha: 'd'.repeat(40) }))).not.toEqual([]);
        expect(provenanceProblems({ ...record, ci: null }, recordRunApi(), undefined)).toEqual([]);
    });

    it('takes no local file to save and reads nothing on bad arguments or a GitHub failure', () => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const never = { root, readRun: () => { throw new Error('must not read'); }, download: () => { throw new Error('must not download'); } };
        for (const args of [['--run=abc'], ['--run=0'], [], ['--from=x.json'], ['--run=1', '--from=x'], ['--run=1', '--attempt=0'],
            ['--run=1', '--run=2'], ['--check=x', '--run=1'], ['--delete=1']]) {
            expect(runSaveReleaseRecord(args, never).exitCode).toBe(2);
        }
        expect(runSaveReleaseRecord(['--run=900'], never)).toEqual({ exitCode: 2, output: 'Cannot read the run or its record: must not read\n' });
        expect(readdirSync(root)).toEqual([]);
    });
});
