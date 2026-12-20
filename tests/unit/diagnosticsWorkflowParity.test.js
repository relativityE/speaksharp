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
// #2100 credential boundary: the only intended delta from the archived originals. Each job gains a main-only
// environment it never had; everything else must still match exactly.
const BOUND = { 'db-grant-check': 'trusted-main-credentials', 'read-authority-preflight': 'trusted-main-credentials' };

describe('read-only diagnostics consolidation', () => {
    it('retains exact proof steps and per-job environment, permissions and outputs', () => {
        expect(Object.keys(active.on)).toEqual(['workflow_dispatch']);
        expect(existsSync('.github/workflows/cloud-test.yml')).toBe(true);
        expect(existsSync('product_release/evidence/retained/workflow-contracts/cloud-test.yml')).toBe(false);
        expect(active.permissions).toEqual({ contents: 'read' });
        expect(active.on.workflow_dispatch.inputs.check.options).toEqual([...checks, 'merge-train-plan']);
        expect(Object.keys(active.on.workflow_dispatch.inputs).length).toBeLessThanOrEqual(25);
        expect(Object.keys(active.jobs)).toEqual(['verify-selection', ...checks, 'merge-train-plan']);
        for (const check of checks) {
            expect(existsSync('.github/workflows/' + check + '.yml')).toBe(false);
            const old = read('product_release/evidence/retained/workflow-contracts/' + check + '.yml');
            expect(old.permissions).toEqual(active.permissions);
            const [[label, definition]] = Object.entries(old.jobs);
            const expected = JSON.parse(JSON.stringify(definition)
                .replaceAll('inputs.reviewed_sha', 'inputs.expected_sha')
                .replaceAll('inputs.target_sha', 'inputs.expected_sha'));
            delete expected.if;
            const { if: guard, needs, environment, ...job } = active.jobs[check];
            // The archived original never had an environment where #2100 binds one; the live job has exactly the binding.
            expect({ check, archived: BOUND[check] ? expected.environment : 'n/a' }).toEqual({ check, archived: BOUND[check] ? undefined : 'n/a' });
            expect({ ...job, environment }).toEqual({ name: label, ...expected, environment: BOUND[check] ?? expected.environment });
            expect(needs).toBe('verify-selection');
            expect(guard).toBe("${{ inputs.check == '" + check + "' && github.ref == 'refs/heads/main' }}");
        }
    });

    it('keeps the Cloud controller in a separate credentialless workflow', () => {
        const cloud = read('.github/workflows/cloud-test.yml');
        expect(Object.keys(cloud.on)).toEqual(['workflow_dispatch']);
        expect(cloud.permissions).toEqual({ contents: 'read' });
        expect(Object.keys(cloud.jobs)).toEqual(['control-plane', 'egress-diagnostic']);
        expect(JSON.stringify(cloud)).not.toContain('gemini-model-currency-proof');
        const executionSettings = read('.github/workflows/ci.yml').jobs['full-evidence'].steps
            .find(step => step.name === 'Bind package inputs for Python execution evidence');
        expect(executionSettings.run).toContain('CLOUD_TEST_YML=$GITHUB_WORKSPACE/.github/workflows/cloud-test.yml');
        expect(executionSettings.run).not.toContain('diagnostics.yml');
        expect(JSON.stringify(active.jobs['gemini-model-currency-proof'])).not.toContain('secrets.');
    });

    it.each([
        ['allows trusted DB catalog audit', 'db-grant-check', 'refs/heads/main', '', '', '', 0],
        ['refuses a topic-branch audit', 'db-grant-check', 'refs/heads/topic', '', '', '', 1],
        ['allows an exact Gemini proof SHA', 'gemini-model-currency-proof', 'refs/heads/main', sha, '', '', 0],
        ['rejects a malformed Gemini proof SHA', 'gemini-model-currency-proof', 'refs/heads/main', 'not a sha', '', '', 1],
        ['allows a confirmed read-only identity audit', 'unaffiliated-identity-audit', 'refs/heads/main', '', 'example.test', 'READ ONLY IDENTITY INVENTORY', 0],
        ['blocks identity audit without confirmation', 'unaffiliated-identity-audit', 'refs/heads/main', '', 'example.test', 'not approved', 1],
        ['allows the read-only merge train selector', 'merge-train-plan', 'refs/heads/main', '', '', '', 0],
        ['refuses the merge train from a topic branch', 'merge-train-plan', 'refs/heads/topic', '', '', '', 1],
        ['rejects an unknown selector', 'unknown', 'refs/heads/main', '', '', '', 1],
    ])('%s: %s on %s is checked before any secret-bearing job', (_scenario, name, ref, expectedSha, domain, confirm, exit) => {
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
