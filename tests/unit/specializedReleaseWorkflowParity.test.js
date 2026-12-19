import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const read = (path) => parse(readFileSync(path, 'utf8'));
const rc = read('.github/workflows/specialized-release-proofs.yml');
const admission = rc.jobs['specialized-proof-admission'];
const sha = 'a'.repeat(40);

describe('specialized release proofs consolidated without running on ordinary CI', () => {
    it('retains exact legacy proof steps and replies, with explicit isolated dispatch gates', () => {
        expect(Object.keys(rc.on)).toEqual(['workflow_dispatch']);
        expect(Object.keys(rc.on.workflow_dispatch.inputs).length).toBeLessThanOrEqual(25);
        expect(rc.on.workflow_dispatch.inputs.gate.default).toBe('select-proof');
        expect(rc.on.workflow_dispatch.inputs.skip_existing_account_smoke).toMatchObject({ type: 'boolean', default: false });
        expect(rc.on.workflow_dispatch.inputs.gate.options).toContain('private-recording-proof');
        expect(rc.on.workflow_dispatch.inputs.gate.options).toContain('live-release-matrix');
        expect(admission.if).toBeUndefined();
        expect(rc.permissions).toEqual({ contents: 'read' });
        expect(admission.permissions ?? rc.permissions).toEqual({ contents: 'read' });
        expect(read('.github/workflows/rc-gates.yml').jobs['specialized-proof-admission']).toBeUndefined();
        for (const mode of ['private-recording-proof', 'live-release-matrix', 'service-level-evidence']) {
            expect(existsSync('.github/workflows/' + mode + '.yml')).toBe(false);
            const original = read('product_release/evidence/retained/workflow-contracts/' + mode + '.yml');
            for (const [id, source] of Object.entries(original.jobs)) {
                const { if: oldGuard, 'runs-on': oldRunner, permissions: oldPermissions, ...oldJob } = source;
                const { if: guard, needs, permissions, concurrency, ...activeJob } = structuredClone(rc.jobs[id]);
                // R8: the one step a dispatch may leave out is the shared-account smoke, and only when asked.
                const optional = activeJob.steps.filter((step) => 'FREE_TEST_EMAIL' in (step.env ?? {}) && id === 'private-recording-proof');
                for (const step of optional) {
                    expect(step.if).toBe('${{ !inputs.skip_existing_account_smoke }}');
                    delete step.if;
                }
                expect(optional).toHaveLength(id === 'private-recording-proof' ? 1 : 0);
                expect(activeJob).toEqual({ ...oldJob, 'runs-on': id === 'live-stripe-price-audit' ? oldRunner : 'ubuntu-24.04',
                    // R8: three takes on one new account, with time left to delete it.
                    ...(id === 'private-recording-proof' ? { 'timeout-minutes': 40 } : {}) });
                expect(needs).toBe('specialized-proof-admission');
                expect(permissions ?? rc.permissions).toEqual(oldPermissions ?? original.permissions);
                const condition = oldGuard ? " && (" + oldGuard.slice(4, -3) + ")" : '';
                expect(guard).toBe("${{ inputs.gate == '" + mode + "'" + condition + " }}");
                const serialization = ['private-recording-proof', 'service-level-evidence'].includes(id) ? original.concurrency : undefined;
                expect(concurrency).toEqual(serialization);
            }
        }
    });

    it.each([
        ['admits exact trusted main', 'refs/heads/main', sha, sha, 'https://speaksharp-public.vercel.app/', 0],
        ['rejects a different release SHA', 'refs/heads/main', sha, 'b'.repeat(40), 'https://speaksharp-public.vercel.app/', 1],
        ['rejects a non-main ref', 'refs/heads/topic', sha, sha, 'https://speaksharp-public.vercel.app/', 1],
        ['rejects a different origin', 'refs/heads/main', sha, sha, 'https://example.test/', 1],
    ])('%s before the live jobs', (_scenario, ref, actual, expected, url, exit) => {
        expect(JSON.stringify(admission)).not.toContain('secrets.');
        const run = spawnSync('bash', ['-c', admission.steps[0].run], {
            env: { PATH: '/usr/bin:/bin', SELECTED_PROOF: 'private-recording-proof', GITHUB_REF: ref, GITHUB_SHA: actual, EXPECTED_RELEASE_SHA: expected, REQUESTED_BASE_URL: url },
            encoding: 'utf8',
        });
        expect(run.status).toBe(exit);
        expect(admission.steps.at(-1).run).toBe('node scripts/production-release-policy.mjs served');
        const refused = spawnSync('bash', ['-c', admission.steps[0].run], {
            env: { PATH: '/usr/bin:/bin', SELECTED_PROOF: 'select-proof', GITHUB_REF: 'refs/heads/main',
                GITHUB_SHA: sha, EXPECTED_RELEASE_SHA: sha, REQUESTED_BASE_URL: 'https://speaksharp-public.vercel.app/' },
            encoding: 'utf8',
        });
        expect(refused.status).toBe(1);
        expect(refused.stdout).toContain('Select one exact-release proof.');

    });
});
