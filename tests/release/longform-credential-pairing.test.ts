// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { privateBenchmarkRelease } from '../helpers/longformCredentials';

describe('Private benchmarks admit only a reviewed exact-release disposable proof', () => {
    const sha = 'a'.repeat(40);
    const env = {
        EXPECT_RELEASE_SHA: sha, GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ATTEMPT: '1',
        GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_WORKFLOW_REF: 'relativityE/speaksharp/.github/workflows/specialized-release-proofs.yml@refs/heads/main',
        PRIVATE_BENCHMARK_WRITES_ACK: 'PRIVATE-BENCHMARK-RUN-OWNED@' + sha,
        BASE_URL: 'https://speaksharp-public.vercel.app', LIVE_TEST_EMAIL_DOMAIN: 'example.test',
        SUPABASE_URL: 'https://fixture.example.test', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-only',
    };
    it('requires exact write authority', () => {
        expect(() => privateBenchmarkRelease({ ...env, PRIVATE_BENCHMARK_WRITES_ACK: '' })).toThrow(/exact authorized/);
    });
    it('refuses another source, branch, run attempt or workflow', () => {
        for (const change of [{ GITHUB_SHA: 'b'.repeat(40) }, { GITHUB_REF: 'refs/heads/draft' },
            { GITHUB_RUN_ATTEMPT: '2' }, { GITHUB_WORKFLOW_REF: 'wrong' }]) {
            expect(() => privateBenchmarkRelease({ ...env, ...change })).toThrow(/exact authorized/);
        }
    });
    it('refuses missing cleanup capability and another origin', () => {
        for (const change of [{ SUPABASE_SERVICE_ROLE_KEY: '' }, { LIVE_TEST_EMAIL_DOMAIN: '' },
            { BASE_URL: 'https://speaksharp-public.vercel.app.invalid' }]) {
            expect(() => privateBenchmarkRelease({ ...env, ...change })).toThrow(/exact authorized/);
        }
    });
    it('returns only the exact SHA on admitted input', () => {
        expect(privateBenchmarkRelease(env)).toBe(sha);
    });
    it('uses run-owned identities and no browser or credential artifacts for both specs', () => {
        for (const proof of ['cache', 'longform-timing']) {
            const spec = readFileSync(`tests/live/private-${proof}.live.spec.ts`, 'utf8');
            for (const wire of ['await withPrivateBenchmarkAccount(page,', "trace: 'off'", "screenshot: 'off'", "video: 'off'"]) {
                expect(spec).toContain(wire);
            }
            expect(spec).not.toMatch(/(?:_REUSE_|PRO_TEST_|E2E_PRO_|__E2E|__FORCE_TRANSFORMERS|fetchUsageLimit|accountEmail|testInfo\.attach)/);
        }
    });
    it('observes the real trial, confirms consent and requires cleanup readback', () => {
        const helper = readFileSync('tests/helpers/longformCredentials.ts', 'utf8');
        for (const wire of ['await runOwnedIdentityFailures(', 'await trialGrantRow(', 'await gate.confirm()',
            'await page.context().close()', 'await cleanupRunOwnedAccount(', '{ timeout: 150_000 }', ".eq('id', takeId).eq('user_id', account.uid)"]) expect(helper).toContain(wire);
    });
});
