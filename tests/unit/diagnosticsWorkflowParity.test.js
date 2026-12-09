import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const read = (file) => parse(readFileSync(file, 'utf8'));
const active = read('.github/workflows/diagnostics.yml');
const checks = ['db-grant-check', 'read-authority-preflight', 'sentry-diagnose',
    'transcript-retention-preflight', 'unaffiliated-identity-audit', 'vercel-access-diagnostic', 'gemini-model-currency-proof',
    'billing-freeze-check', 'tester-evidence-audit', 'tester-cohort-audit'];
const sha = 'a'.repeat(40);

describe('read-only diagnostics consolidation', () => {
    it('retains exact proof steps and per-job environment, permissions and outputs', () => {
        expect(Object.keys(active.on)).toEqual(['workflow_dispatch']);
        expect(existsSync('.github/workflows/cloud-test.yml')).toBe(false);
        expect(existsSync('product_release/archive/workflows/cloud-test.yml')).toBe(true);
        expect(active.permissions).toEqual({ contents: 'read' });
        expect(active.on.workflow_dispatch.inputs.check.options).toEqual([...checks, 'cloud-test-offline']);
        expect(Object.keys(active.on.workflow_dispatch.inputs).length).toBeLessThanOrEqual(25);
        expect(Object.keys(active.jobs)).toEqual(['verify-selection', ...checks, 'control-plane', 'egress-diagnostic']);
        for (const check of checks) {
            expect(existsSync('.github/workflows/' + check + '.yml')).toBe(false);
            const old = read('product_release/archive/workflows/' + check + '.yml');
            expect(old.permissions).toEqual(active.permissions);
            const [[label, definition]] = Object.entries(old.jobs);
            const expected = JSON.parse(JSON.stringify(definition)
                .replaceAll('inputs.reviewed_sha', 'inputs.expected_sha')
                .replaceAll('inputs.target_sha', 'inputs.expected_sha'));
            delete expected.if;
            const { if: guard, needs, ...job } = active.jobs[check];
            expect(job).toEqual({ name: label, ...expected });
            expect(needs).toBe('verify-selection');
            expect(guard).toBe("${{ inputs.check == '" + check + "' && github.ref == 'refs/heads/main' }}");
        }
    });

    it.each([
        ['db-grant-check', 'refs/heads/main', '', '', '', 0],
        ['db-grant-check', 'refs/heads/topic', '', '', '', 1],
        ['gemini-model-currency-proof', 'refs/heads/main', sha, '', '', 0],
        ['gemini-model-currency-proof', 'refs/heads/main', 'not a sha', '', '', 1],
        ['unaffiliated-identity-audit', 'refs/heads/main', '', 'example.test', 'READ ONLY IDENTITY INVENTORY', 0],
        ['unaffiliated-identity-audit', 'refs/heads/main', '', 'example.test', 'not approved', 1],
        ['unknown', 'refs/heads/main', '', '', '', 1],
    ])('validates %s / %s before any secret-bearing job', (name, ref, expectedSha, domain, confirm, exit) => {
        const preflight = active.jobs['verify-selection'];
        expect(JSON.stringify(preflight)).not.toContain('secrets.');
        const run = spawnSync('bash', ['-c', preflight.steps[0].run], {
            env: { PATH: '/usr/bin:/bin', GITHUB_REF: ref, SELECTED_CHECK: name,
                EXPECTED_SHA: expectedSha, IDENTITY_DOMAIN: domain, CONFIRM: confirm },
            encoding: 'utf8',
        });
        expect(run.status).toBe(exit);
    });
});
