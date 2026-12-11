// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REQUIRED_RELEASE_JOBS } from '../../scripts/production-release-policy.mjs';
import { evaluateReviewQualification } from '../../scripts/review-qualification.mjs';
import { verifyCandidateRecordPostimages } from '../../scripts/collect-review-qualification.mjs';

const repository = 'relativityE/speaksharp';
const head = 'a'.repeat(40), base = 'b'.repeat(40), treeSha = 'c'.repeat(40);
const releaseSha = 'd'.repeat(40), number = 2121;
const docs = 'product_release/RELEASE_STATUS.md';
const path = `product_release/release-records/${releaseSha}-candidate-run42-2.json`;
const receipt = {
    schemaVersion: 2, state: 'CANDIDATE', phase: 'candidate', operation: 'frontend', releaseSha,
    observedAt: '2026-12-08T11:00:00Z', acceptance: 'NOT_EVALUATED',
    ci: { workflow: 'ci.yml', event: 'push', branch: 'main', runId: 41, attempt: 1 },
    recordRun: { workflow: 'release-record.yml', runId: 42, attempt: 2 },
    requiredJobs: REQUIRED_RELEASE_JOBS.map(name => ({ name, conclusion: 'success' })),
    production: Object.fromEntries(['frontend', 'edge', 'schema', 'settings'].map(key => [key, { state: 'UNVERIFIED' }])),
    controls: { staleSha: 'HELD', edgeWithoutReceipt: 'HELD' },
};
const candidate = JSON.stringify({ state: 'CANDIDATE', record: receipt }) + '\n';
const run = {
    repository: { full_name: repository }, head_repository: { full_name: repository }, head_branch: 'main',
    head_sha: releaseSha, status: 'completed', conclusion: 'success',
};
const qualify = (evidence, extra = {}) => evaluateReviewQualification({
    repository, pullRequestNumber: number, baseSha: base, currentSha: head, reviewedSha: head,
    changedFiles: [docs, path], reviewStatus: 'completed', findingCount: 0,
    generatedAt: new Date().toISOString(), candidateRecordEvidence: evidence, ...extra,
});

function fixture(options = {}) {
    const text = options.text ?? candidate;
    const bytes = Buffer.from(text);
    const oid = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    const currentPath = options.path ?? path;
    const names = { nameWithOwner: repository };
    const pullRequest = {
        number, headRefOid: head, baseRefOid: base, headRepository: names, baseRepository: names, baseRefName: 'main',
        files: { pageInfo: { hasNextPage: options.incomplete ?? false }, nodes: [
            { path: docs, changeType: 'MODIFIED' },
            { path: currentPath, changeType: options.changeType ?? 'ADDED' },
        ] },
    };
    return verifyCandidateRecordPostimages({
        repository, number, pullRequest,
        request: async endpoint => {
            if (endpoint.endsWith(`/git/commits/${head}`)) return { sha: head, tree: { sha: treeSha } };
            if (endpoint.endsWith(`/git/trees/${treeSha}?recursive=1`)) return {
                sha: treeSha, truncated: options.truncated ?? false,
                tree: [{ path: currentPath, type: 'blob', mode: options.mode ?? '100644', sha: oid, size: bytes.length }],
            };
            if (endpoint.endsWith(`/git/blobs/${oid}`)) return {
                sha: oid, size: bytes.length, encoding: 'base64', content: bytes.toString('base64'),
            };
            if (endpoint.endsWith('/actions/runs/42/attempts/2')) return {
                ...run, id: 42, run_attempt: options.writerAttempt ?? 2, event: 'workflow_run',
                path: '.github/workflows/release-record.yml',
            };
            if (endpoint.endsWith('/actions/runs/41/attempts/1')) return {
                ...run, id: 41, run_attempt: 1, event: 'push', path: '.github/workflows/ci.yml',
                conclusion: options.ciConclusion ?? 'success',
            };
            throw new Error('unexpected immutable source lookup');
        },
        download: async (id, attempt) => id === 42 && attempt === 2 ? options.artifact ?? candidate : null,
    });
}

describe('canonical docs and GitHub-generated candidate release records', () => {
    it('qualifies the actual reviewed head after the bytes and provenance are bound', async () => {
        const verified = await fixture();
        expect(verified).toEqual({repository, number, headSha: head, baseSha: base, paths: [path]});
        expect(qualify(verified)).toMatchObject({ qualified: true, reviewScope: 'canonical_product_release_documentation' });
    });
    it.each([
        ['no appending arbitrary JSON', { path: 'product_release/release-records/extra.json' }],
        ['no mismatched canonical name', { path: path.replace('run42', 'run99') }],
        ['no malformed contents', { text: 'not JSON' }],
        ['no overwritten record', { changeType: 'MODIFIED' }],
        ['no deleted record', { changeType: 'DELETED' }],
        ['no symlink', { mode: '120000' }],
        ['no truncated tree', { truncated: true }],
        ['no incomplete changed-file set', { incomplete: true }],
        ['no incorrect writer attempt', { writerAttempt: 3 }],
        ['no failed CI provenance', { ciConclusion: 'failure' }],
        ['no missing bytes', { artifact: '' }],
        ['no tampered bytes', { artifact: candidate.trimEnd() }],
    ])('%s', async (_case, options) => {
        const verified = await fixture(options);
        expect(verified).toBeNull();
        expect(qualify(verified).qualified).toBe(false);
    });
    it('cannot reuse evidence for another base or skip clean exact-head review', async () => {
        const verified = await fixture();
        for (const change of [{baseSha: 'e'.repeat(40)}, {reviewedSha: 'e'.repeat(40)}, {findingCount: 1},
            {changedFiles: [path]}, {changedFiles: [docs, path, 'product_release/unrelated.json']}]) {
            expect(qualify(verified, change).qualified).toBe(false);
        }
    });
});
