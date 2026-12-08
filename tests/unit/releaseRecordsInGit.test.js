// @vitest-environment node
// Acceptance: every saved release record is readable from Git alone, after GitHub has deleted the Actions run.
// No network, no artifact download: only the files under product_release/release-records/.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';
import { RELEASE_RECORDS_DIR, validateReleaseRecordFile } from '../../scripts/lib/releaseRecordFile.mjs';
import { runSaveReleaseRecord, saveReleaseRecord } from '../../scripts/save-release-record.mjs';

const files = readdirSync(RELEASE_RECORDS_DIR).filter(name => !name.startsWith('.'));
const read = (name) => readFileSync(join(RELEASE_RECORDS_DIR, name), 'utf8');

describe('saved release records (Git only)', () => {
    it('the directory holds only record files, and at least the first automatic record', () => {
        expect(files).toContain('192977d2f7358c67181d93ac790a8c25ad43db41-candidate-20261208T000728Z.json');
        for (const name of files) expect(name).toMatch(/^[0-9a-f]{40}-(candidate|live)(-hold)?-\d{8}T\d{6}Z\.json$/);
    });

    it.each(files)('%s is a valid record, saved under its own name', (name) => {
        const result = validateReleaseRecordFile(read(name));
        expect(result.errors).toEqual([]);
        expect(result.fileName).toBe(name);
        const { record } = JSON.parse(read(name));
        expect(name.startsWith(record.releaseSha)).toBe(true);
        expect(record.observedAt).toMatch(/Z$/);
        expect(record.ci === null || (record.ci.runId > 0 && record.ci.attempt > 0)).toBe(true);
        // v2 carries what the expired run can no longer show: both safety checks and every required job (HOLD may
        // stop before the jobs were read). The pre-v2 first record has neither field.
        const v2 = result.version === 'v2';
        expect(v2 ? Object.keys(record.controls).sort() : null).toEqual(v2 ? ['edgeWithoutReceipt', 'staleSha'] : null);
        const fullJobs = v2 && record.state !== 'HOLD';
        expect(fullJobs ? record.requiredJobs.map(job => job.name) : null).toEqual(fullJobs ? REQUIRED_RELEASE_JOBS : null);
    });

    it('the first automatic record is the exact main 192977d2 candidate from CI 47948184057 attempt 1 (pre-v2)', () => {
        const text = read('192977d2f7358c67181d93ac790a8c25ad43db41-candidate-20261208T000728Z.json');
        expect(validateReleaseRecordFile(text).version).toBe('pre-v2');
        const { state, record } = JSON.parse(text);
        expect(state).toBe('CANDIDATE');
        expect(record.releaseSha).toBe('192977d2f7358c67181d93ac790a8c25ad43db41');
        expect(record.ci).toMatchObject({ runId: 47948184057, attempt: 1 });
        expect(record.observedAt).toBe('2026-12-08T00:07:28.702Z');
    });
});

// A valid v2 record and a set of broken copies. Each broken copy must be refused.
const sha = 'c'.repeat(40);
const v2 = (overrides = {}, recordOverrides = {}) => {
    const record = {
        schemaVersion: 2, state: 'CANDIDATE', phase: 'candidate', operation: 'frontend', releaseSha: sha,
        observedAt: '2026-12-08T01:00:00.000Z',
        ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 5, attempt: 1 },
        requiredJobs: REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'success' })),
        production: { frontend: { state: 'UNVERIFIED' }, edge: { state: 'UNVERIFIED' }, schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } },
        acceptance: 'NOT_EVALUATED',
        controls: { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' },
        ...recordOverrides,
    };
    return JSON.stringify({ state: record.state, record, ...overrides }) + '\n';
};
const hold = (recordOverrides = {}) => v2({}, { state: 'HOLD', reason: 'required_job_not_passed', ...recordOverrides });

describe('the validator refuses anything a saved record must not be', () => {
    it('accepts a complete CANDIDATE, VERIFIED_LIVE and HOLD', () => {
        expect(validateReleaseRecordFile(v2()).errors).toEqual([]);
        expect(validateReleaseRecordFile(v2({}, { state: 'VERIFIED_LIVE', phase: 'live',
            production: { frontend: { state: 'VERIFIED', sha, source: 'https://speaksharp-public.vercel.app' },
                edge: { state: 'UNVERIFIED' }, schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } } })).errors).toEqual([]);
        const held = validateReleaseRecordFile(hold({ requiredJobs: REQUIRED_RELEASE_JOBS.map(name =>
            ({ name, conclusion: name === 'build' ? 'failure' : 'success' })) }));
        expect(held.errors).toEqual([]);
        expect(held.fileName).toBe(`${sha}-candidate-hold-20261208T010000Z.json`);
        expect(validateReleaseRecordFile(hold({ ci: null, requiredJobs: [], reason: 'main_not_at_sha' })).errors).toEqual([]);
    });

    it.each([
        ['a missing required job', v2({}, { requiredJobs: REQUIRED_RELEASE_JOBS.slice(1).map(name => ({ name, conclusion: 'success' })) })],
        ['a failed job on a CANDIDATE', v2({}, { requiredJobs: REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: name === 'build' ? 'failure' : 'success' })) })],
        ['a safety check not held', v2({}, { controls: { staleSha: 'NOT_HELD', edgeWithoutReceipt: 'HELD' } })],
        ['no safety checks', v2({}, { controls: undefined })],
        ['a short SHA', v2({}, { releaseSha: sha.slice(1) })],
        ['a HOLD without a reason', hold({ reason: undefined })],
        ['a HOLD with an unknown reason', hold({ reason: 'looked fine' })],
        ['a CANDIDATE with a reason', v2({}, { reason: 'ci_run_not_green' })],
        ['a CANDIDATE without CI', v2({}, { ci: null })],
        ['a CI run that is not a main push', v2({}, { ci: { workflow: 'ci.yml', event: 'pull_request', branch: 'main', runId: 5, attempt: 1 } })],
        ['an unsanitized extra field', v2({}, { ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 5, attempt: 1, token: 'x' } })],
        ['an extra top-level field', v2({ logs: 'x' })],
        ['a verified Edge', v2({}, { production: { frontend: { state: 'UNVERIFIED' }, edge: { state: 'VERIFIED' }, schema: { state: 'UNVERIFIED' }, settings: { state: 'UNVERIFIED' } } })],
        ['a live record with an unverified frontend', v2({}, { state: 'VERIFIED_LIVE', phase: 'live' })],
        ['a mismatched top-level state', v2({ state: 'VERIFIED_LIVE' })],
        ['acceptance claimed', v2({}, { acceptance: 'PASS' })],
        ['a local time', v2({}, { observedAt: '2026-12-08 01:00' })],
        ['a HOLD with no SHA (cannot be filed)', hold({ releaseSha: null })],
        ['not JSON', 'nope'],
    ])('refuses %s', (_label, text) => {
        expect(validateReleaseRecordFile(text).ok).toBe(false);
    });
});

describe('the release-docs save step', () => {
    it('saves byte for byte, refuses an overwrite and refuses an invalid record', () => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const text = v2();
        expect(saveReleaseRecord(text, root)).toEqual({ exitCode: 0, output: `Saved ${RELEASE_RECORDS_DIR}/${sha}-candidate-20261208T010000Z.json (v2)\n` });
        expect(readFileSync(join(root, RELEASE_RECORDS_DIR, `${sha}-candidate-20261208T010000Z.json`), 'utf8')).toBe(text);
        expect(saveReleaseRecord(text, root).exitCode).toBe(1);
        expect(saveReleaseRecord(v2({}, { releaseSha: sha.slice(1) }), root).exitCode).toBe(1);
        expect(readdirSync(join(root, RELEASE_RECORDS_DIR))).toEqual([`${sha}-candidate-20261208T010000Z.json`]);
    });

    it('--run downloads only through the injected reader and validates before writing', () => {
        const root = mkdtempSync(join(tmpdir(), 'saved-records-'));
        const asked = [];
        const result = runSaveReleaseRecord(['--run=47950790700'], { root, download: (id) => { asked.push(id); return hold(); } });
        expect(asked).toEqual(['47950790700']);
        expect(result.exitCode).toBe(0);
        expect(readdirSync(join(root, RELEASE_RECORDS_DIR))).toEqual([`${sha}-candidate-hold-20261208T010000Z.json`]);
        for (const args of [['--run=abc'], [], ['--run=1', '--from=x'], ['--delete=1']]) {
            expect(runSaveReleaseRecord(args, { root, download: () => { throw new Error('must not download'); } }).exitCode).toBe(2);
        }
    });
});
