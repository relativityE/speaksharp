// @vitest-environment node
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

describe('release documentation shadow workflow', () => {
    const read = () => readFileSync(new URL('../../.github/workflows/release-documentation-shadow.yml', import.meta.url), 'utf8');

    it('only reads authorized main CI when manually dispatched; never deploys', () => {
        const text = read();
        const workflow = load(text);
        expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
        expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
        expect(Object.keys(workflow.jobs)).toEqual(['shadow-record']);
        const job = workflow.jobs['shadow-record'];
        expect(job.if).toBe("${{ github.ref == 'refs/heads/main' }}");
        expect(job.environment).toBeUndefined();
        expect(job.steps[0].with).toEqual({ ref: '${{ github.sha }}', 'persist-credentials': false });
        expect(text).not.toMatch(/secrets\.|vercel|supabase|workflow_call|gh workflow run/i);
        expect(text).not.toMatch(/check-docs-currency|GITHUB_OUTPUT|--phase=live/);
    });

    it('emits one candidate record per operation, with exact inputs and no permissions expansion', () => {
        const workflow = load(read());
        const job = workflow.jobs['shadow-record'];
        expect(job.strategy.matrix.operation).toEqual(['frontend', 'edge-functions']);
        const generate = job.steps.find(step => step.name === 'Generate candidate documentation');
        expect(generate.env).toEqual({
            DEPLOY_PRODUCTION: 'true',
            OPERATION: '${{ matrix.operation }}',
            EXPECTED_HEAD_SHA: '${{ inputs.expected_head_sha }}',
            GH_TOKEN: '${{ github.token }}',
        });
        expect(generate.run).toContain('node scripts/production-release-record.mjs --phase=candidate --format=json');
        expect(generate.run).toContain('.state == "CANDIDATE"');
        expect(generate.run).toContain('.record.releaseSha == $sha');
        expect(generate.run).toContain('.record.operation == $operation');
        expect(job.steps.at(-1).with['if-no-files-found']).toBe('error');
    });
});
